package app.pickleclone.protocol

import io.ktor.http.HttpStatusCode
import io.ktor.server.response.respond
import io.ktor.websocket.CloseReason
import io.ktor.websocket.Frame
import io.ktor.websocket.close
import io.ktor.websocket.readText
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** 전송 계약(명세 13): WebSocket. 엔진을 바꿔도 같아야 한다. */
class WebSocketContractTest {
    private val server = ContractServer()

    @AfterTest
    fun tearDown() = server.close()

    private sealed interface Signal {
        data class Text(val text: String) : Signal
        data class Closed(val code: Int) : Signal
        data object Failure : Signal
    }

    private class Collector : ChatTransport.Listener {
        val signals = Channel<Signal>(Channel.UNLIMITED)

        override fun onText(text: String) {
            signals.trySend(Signal.Text(text))
        }

        override fun onClosed(code: Int, reason: String) {
            signals.trySend(Signal.Closed(code))
        }

        override fun onFailure(cause: Throwable) {
            signals.trySend(Signal.Failure)
        }

        suspend fun next(): Signal = withTimeout(5_000) { signals.receive() }
    }

    private fun transport(
        pingMillis: Long = HttpDefaults.PING_INTERVAL_MILLIS,
        socketTimeoutMillis: Long = HttpDefaults.SOCKET_TIMEOUT_MILLIS,
    ) = WebSocketChatTransport(server.url, pingMillis, socketTimeoutMillis) { "Asia/Seoul" }

    @Test
    fun 토큰과_after_와_시간대로_붙고_양쪽으로_말이_오간다() = runBlocking {
        server.handle = { call, _ ->
            call.rawWebSocket {
                outgoing.send(Frame.Text("hello"))
                flush()
                for (frame in incoming) {
                    if (frame is Frame.Text) {
                        outgoing.send(Frame.Text("echo:" + frame.readText()))
                        flush()
                    }
                }
            }
        }
        val listener = Collector()
        val connection = transport().connect(42, "tok", listener)
        assertEquals(Signal.Text("hello"), listener.next())
        val request = server.next()
        assertEquals("/v1/ws?after=42", request.uri)
        assertEquals("Bearer tok", request.header("Authorization"))
        assertEquals("Asia/Seoul", request.header("X-Time-Zone"))
        assertTrue(request.header("User-Agent").orEmpty().startsWith("okhttp/"))
        assertTrue(connection.send("hi"))
        assertEquals(Signal.Text("echo:hi"), listener.next())
        connection.cancel()
    }

    @Test
    fun 업그레이드가_401_이면_만료와_같게_알린다() = runBlocking {
        server.handle = { call, _ -> call.respond(HttpStatusCode.Unauthorized) }
        val listener = Collector()
        transport().connect(null, "old", listener)
        assertEquals(Signal.Closed(CLOSE_TOKEN_EXPIRED), listener.next())
        assertEquals("/v1/ws", server.next().uri)
    }

    @Test
    fun 업그레이드가_다른_이유로_실패하면_실패로_알린다() = runBlocking {
        server.handle = { call, _ -> call.respond(HttpStatusCode.ServiceUnavailable) }
        val listener = Collector()
        transport().connect(null, "t", listener)
        assertEquals(Signal.Failure, listener.next())
    }

    @Test
    fun 서버에_닿지_못하면_실패로_알린다() = runBlocking {
        val dead = transport()
        server.close()
        val listener = Collector()
        dead.connect(null, "t", listener)
        assertEquals(Signal.Failure, listener.next())
    }

    @Test
    fun 서버가_닫으면_그_번호를_알린다() = runBlocking {
        server.handle = { call, _ ->
            call.rawWebSocket {
                close(CloseReason(CLOSE_TOKEN_EXPIRED.toShort(), "token_expired"))
                for (frame in incoming) if (frame is Frame.Close) break
            }
        }
        val listener = Collector()
        transport().connect(null, "t", listener)
        assertEquals(Signal.Closed(CLOSE_TOKEN_EXPIRED), listener.next())
    }

    @Test
    fun 끊기기_전에_온_것은_순서대로_모두_받는다() = runBlocking {
        server.handle = { call, _ ->
            call.rawWebSocket {
                repeat(500) { outgoing.send(Frame.Text("$it")) }
                flush()
                // 닫는 인사 없이 끊는다.
            }
        }
        val listener = Collector()
        transport().connect(null, "t", listener)
        repeat(500) { assertEquals(Signal.Text("$it"), listener.next()) }
        val last = listener.next()
        assertTrue(last is Signal.Failure || last is Signal.Closed, "$last")
    }

    @Test
    fun 큰_메시지를_주고받는다() = runBlocking {
        val big = "c".repeat(3 * 1024 * 1024)
        val received = CompletableDeferred<Int>()
        server.handle = { call, _ ->
            call.rawWebSocket {
                outgoing.send(Frame.Text(big))
                flush()
                for (frame in incoming) if (frame is Frame.Text) received.complete(frame.data.size)
            }
        }
        val listener = Collector()
        val connection = transport().connect(null, "t", listener)
        assertEquals(big.length, (listener.next() as Signal.Text).text.length)
        assertTrue(connection.send(big))
        assertEquals(big.length, withTimeout(5_000) { received.await() })
        connection.cancel()
    }

    @Test
    fun 업그레이드에_답이_없으면_시간_제한으로_실패한다() = runBlocking {
        server.handle = { _, _ -> awaitCancellation() }
        val listener = Collector()
        transport(socketTimeoutMillis = 200).connect(null, "t", listener)
        assertEquals(Signal.Failure, listener.next())
    }

    @Test
    fun 끊은_뒤에도_같은_transport_로_다시_붙는다() = runBlocking {
        server.handle = { call, _ ->
            call.rawWebSocket {
                outgoing.send(Frame.Text("hello"))
                flush()
                // 자동 응답이 없어 닫는 인사를 직접 돌려준다.
                for (frame in incoming) if (frame is Frame.Close) break
                close(CloseReason(1000, ""))
            }
        }
        val transport = transport()
        repeat(2) {
            val listener = Collector()
            val connection = transport.connect(null, "t", listener)
            assertEquals(Signal.Text("hello"), listener.next())
            connection.close()
            assertEquals(Signal.Closed(1000), listener.next())
        }
    }

    @Test
    fun 조용해도_읽기_제한으로_끊지_않는다() = runBlocking {
        server.handle = { call, _ ->
            call.rawWebSocket {
                delay(500)
                outgoing.send(Frame.Text("late"))
                flush()
                awaitCancellation()
            }
        }
        val listener = Collector()
        val connection = transport(socketTimeoutMillis = 200).connect(null, "t", listener)
        assertEquals(Signal.Text("late"), listener.next())
        connection.cancel()
    }

    @Test
    fun ping_을_보내고_답이_없으면_끊긴_것으로_본다() = runBlocking {
        val pinged = CompletableDeferred<Unit>()
        server.handle = { call, _ ->
            call.rawWebSocket {
                for (frame in incoming) if (frame is Frame.Ping) pinged.complete(Unit)
            }
        }
        val listener = Collector()
        transport(pingMillis = 200).connect(null, "t", listener)
        withTimeout(5_000) { pinged.await() }
        assertEquals(Signal.Failure, listener.next())
    }

    @Test
    fun cancel_은_인사_없이_버린다() = runBlocking {
        val gone = CompletableDeferred<Boolean>()
        server.handle = { call, _ ->
            call.rawWebSocket {
                outgoing.send(Frame.Text("hello"))
                flush()
                var closed = false
                runCatching { for (frame in incoming) if (frame is Frame.Close) closed = true }
                gone.complete(closed)
            }
        }
        val listener = Collector()
        val connection = transport().connect(null, "t", listener)
        listener.next()
        connection.cancel()
        assertEquals(false, withTimeout(5_000) { gone.await() })
    }
}

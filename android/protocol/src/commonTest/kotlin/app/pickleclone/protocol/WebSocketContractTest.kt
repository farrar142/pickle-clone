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
        assertEquals(defaultUserAgent, request.header("User-Agent"))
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
    fun 리스너가_던지면_실패로_알린다() = runBlocking {
        server.handle = { call, _ ->
            call.rawWebSocket {
                outgoing.send(Frame.Text("hello"))
                flush()
                awaitCancellation()
            }
        }
        val collector = Collector()
        transport().connect(
            null,
            "t",
            object : ChatTransport.Listener by collector {
                override fun onText(text: String): Unit = error("boom")
            },
        )
        assertEquals(Signal.Failure, collector.next())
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
    fun 인사_없이_끊긴_뒤_같은_transport_로_다시_붙는다() = runBlocking {
        var opened = 0
        server.handle = { call, _ ->
            val number = ++opened
            call.rawWebSocket {
                outgoing.send(Frame.Text("$number"))
                flush()
                // 첫 연결은 닫는 인사 없이 끊는다.
                if (number > 1) awaitCancellation()
            }
        }
        val transport = transport()
        val first = Collector()
        transport.connect(null, "t", first)
        assertEquals(Signal.Text("1"), first.next())
        val end = first.next()
        assertTrue(end is Signal.Failure || end is Signal.Closed, "$end")
        val second = Collector()
        val connection = transport.connect(7, "t", second)
        assertEquals(Signal.Text("2"), second.next())
        connection.cancel()
    }

    @Test
    fun cancel_은_답을_기다리지_않고_버리며_쌓인_말을_내보내지_않는다() = runBlocking {
        val cancelled = CompletableDeferred<Unit>()
        val gone = CompletableDeferred<Pair<Int, List<Int>>>()
        server.handle = { call, _ ->
            call.rawWebSocket {
                outgoing.send(Frame.Text("hello"))
                flush()
                var texts = 0
                val closes = mutableListOf<Int>()
                // 버리기 전에는 읽지 않는다. 테스트 스레드가 늦어도 쌓인 말이 다 나가지 않는다.
                cancelled.await()
                runCatching {
                    for (frame in incoming) {
                        if (frame is Frame.Text) texts++
                        if (frame is Frame.Close) closes += frame.data.size
                    }
                }
                gone.complete(texts to closes)
            }
        }
        val listener = Collector()
        val connection = transport().connect(null, "t", listener)
        listener.next()
        val queued = "q".repeat(100 * 1024)
        // OkHttp 의 보내기 대기열 상한(16 MiB)을 넘기면 스스로 닫기 시작하므로 그 아래로 쌓는다.
        repeat(150) { connection.send(queued) }
        connection.cancel()
        cancelled.complete(Unit)
        val (texts, closes) = withTimeout(5_000) { gone.await() }
        assertTrue(texts < 150, "$texts")
        assertTrue(closes == emptyList<Int>() || closes == cancelCloseFrames, "$closes")
        assertTrue(listener.signals.tryReceive().isFailure)
    }
}

/** 버릴 때 서버에 보이는 닫기 프레임의 길이들. */
internal expect val cancelCloseFrames: List<Int>

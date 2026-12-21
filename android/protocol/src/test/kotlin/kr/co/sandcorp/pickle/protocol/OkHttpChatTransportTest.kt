package kr.co.sandcorp.pickle.protocol

import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

class OkHttpChatTransportTest {
    private val server = MockWebServer()

    @After
    fun tearDown() = server.shutdown()

    private class Collector : ChatTransport.Listener {
        val texts = LinkedBlockingQueue<String>()
        val closed = LinkedBlockingQueue<Int>()
        val failures = LinkedBlockingQueue<Throwable>()

        override fun onText(text: String) {
            texts.put(text)
        }

        override fun onClosed(code: Int, reason: String) {
            closed.put(code)
        }

        override fun onFailure(cause: Throwable) {
            failures.put(cause)
        }
    }

    @Test
    fun Authorization_헤더와_after_로_붙고_양쪽으로_말이_오간다() {
        val serverSide = LinkedBlockingQueue<String>()
        var serverSocket: WebSocket? = null
        server.enqueue(
            MockResponse().withWebSocketUpgrade(
                object : WebSocketListener() {
                    override fun onOpen(webSocket: WebSocket, response: Response) {
                        serverSocket = webSocket
                        webSocket.send("""{"type":"hello"}""")
                    }

                    override fun onMessage(webSocket: WebSocket, text: String) {
                        serverSide.put(text)
                    }
                },
            ),
        )
        server.start()
        val t = OkHttpChatTransport(server.url("/"))
        val l = Collector()
        val conn = t.connect(42, "tok", l)
        assertEquals("""{"type":"hello"}""", l.texts.poll(5, TimeUnit.SECONDS))
        val req = server.takeRequest()
        assertEquals("/v1/ws?after=42", req.path)
        assertEquals("Bearer tok", req.getHeader("Authorization"))
        assertEquals(true, conn.send("ping-from-app"))
        assertEquals("ping-from-app", serverSide.poll(5, TimeUnit.SECONDS))
        serverSocket!!.close(CLOSE_TOKEN_EXPIRED, "token_expired")
        assertEquals(CLOSE_TOKEN_EXPIRED, l.closed.poll(5, TimeUnit.SECONDS))
    }

    @Test
    fun 업그레이드가_401_이면_만료와_같게_알린다() {
        server.enqueue(MockResponse().setResponseCode(401))
        server.start()
        val l = Collector()
        OkHttpChatTransport(server.url("/")).connect(null, "old", l)
        assertEquals(CLOSE_TOKEN_EXPIRED, l.closed.poll(5, TimeUnit.SECONDS))
    }
}

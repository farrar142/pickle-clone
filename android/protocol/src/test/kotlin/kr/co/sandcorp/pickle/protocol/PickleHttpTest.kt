package kr.co.sandcorp.pickle.protocol

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.Request
import org.junit.Assert.assertEquals
import org.junit.Test

class PickleHttpTest {
    @Test
    fun 요청마다_지금의_시간대를_싣는다() {
        MockWebServer().use { server ->
            server.start()
            var zone = "Asia/Seoul"
            val http = pickleHttpClient { zone }
            fun send(): String? {
                server.enqueue(MockResponse())
                http.newCall(Request.Builder().url(server.url("/")).build()).execute().close()
                return server.takeRequest().getHeader("X-Time-Zone")
            }
            assertEquals("Asia/Seoul", send())
            zone = "Europe/Paris"
            assertEquals("Europe/Paris", send())
        }
    }
}

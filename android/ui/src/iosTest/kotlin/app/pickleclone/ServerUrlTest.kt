package app.pickleclone

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFails

class ServerUrlTest {
    @Test
    fun `https 는 어느 빌드나 쓴다`() {
        assertEquals("https://pickle.example.com", serverUrl("https://pickle.example.com/", allowLocalHttp = false))
    }

    @Test
    fun `로컬 http 는 개발 빌드만 쓴다`() {
        listOf("http://localhost:8000", "http://127.0.0.1:8000", "http://192.168.0.2", "http://mac.local:8000").forEach {
            assertEquals(it, serverUrl(it, allowLocalHttp = true))
            assertFails { serverUrl(it, allowLocalHttp = false) }
        }
    }

    @Test
    fun `바깥 http 와 주소가 아닌 값은 쓰지 않는다`() {
        listOf("http://pickle.example.com", "http://172.32.0.1", "ftp://localhost", "", "pickle.example.com").forEach {
            assertFails { serverUrl(it, allowLocalHttp = true) }
        }
    }
}

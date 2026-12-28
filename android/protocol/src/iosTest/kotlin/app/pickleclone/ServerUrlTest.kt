package app.pickleclone

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ServerUrlTest {
    @Test
    fun `https 는 어느 빌드나 쓴다`() {
        assertEquals("https://pickle.example.com", serverUrl("https://pickle.example.com/", allowLocalHttp = false))
    }

    @Test
    fun `로컬 http 는 개발 빌드만 쓴다`() {
        listOf("http://localhost:8000", "http://127.0.0.1:8000", "http://mac.local:8000").forEach {
            assertEquals(it, serverUrl(it, allowLocalHttp = true))
            assertFails { serverUrl(it, allowLocalHttp = false) }
        }
    }

    @Test
    fun `바깥 http 와 주소가 아닌 값은 쓰지 않는다`() {
        listOf("http://pickle.example.com", "http://203.0.113.5", "ftp://localhost", "", "pickle.example.com").forEach {
            assertFails { serverUrl(it, allowLocalHttp = true) }
        }
    }

    @Test
    fun `실기기 시험 빌드는 바깥 http 도 쓴다`() {
        assertEquals("http://203.0.113.5:8000", serverUrl("http://203.0.113.5:8000/", allowLocalHttp = false, allowRemoteHttp = true))
        listOf("ftp://localhost", "", "pickle.example.com").forEach {
            assertFails { serverUrl(it, allowLocalHttp = true, allowRemoteHttp = true) }
        }
    }

    @Test
    fun `사설 대역만 로컬로 본다`() {
        listOf(listOf(10, 0, 0, 2), listOf(192, 168, 0, 2), listOf(172, 16, 0, 1), listOf(172, 31, 0, 1)).forEach {
            assertTrue(isPrivateV4(it), "$it")
        }
        listOf(listOf(172, 15, 0, 1), listOf(172, 32, 0, 1), listOf(192, 169, 0, 1), listOf(192, 168, 0, 256)).forEach {
            assertFalse(isPrivateV4(it), "$it")
        }
    }
}

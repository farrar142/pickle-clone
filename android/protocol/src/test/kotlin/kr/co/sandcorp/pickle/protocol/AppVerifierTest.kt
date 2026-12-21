package kr.co.sandcorp.pickle.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AppVerifierTest {
    @Test
    fun 해시는_SHA256_base64url_패딩없음() {
        // sha256("abc") = ba7816bf… → base64url
        assertEquals("ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0", AppVerifier.challenge("abc"))
    }

    @Test
    fun 서버가_받는_꼴_43자_base64url() {
        val c = AppVerifier.challenge(AppVerifier.newVerifier())
        assertTrue(Regex("^[A-Za-z0-9_-]{43}$").matches(c))
    }

    @Test
    fun 베리파이어는_매번_다르다() {
        assertNotEquals(AppVerifier.newVerifier(), AppVerifier.newVerifier())
    }
}

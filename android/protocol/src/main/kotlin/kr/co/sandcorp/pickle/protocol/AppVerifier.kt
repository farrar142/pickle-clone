package kr.co.sandcorp.pickle.protocol

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

/** 로그인 티켓을 가로채도 쓸 수 없게 하는 앱 쪽 비밀(PKCE 와 같은 꼴). 서버에는 해시(app_challenge)만 먼저 간다. */
object AppVerifier {
    private val b64 = Base64.getUrlEncoder().withoutPadding()

    fun newVerifier(random: SecureRandom = SecureRandom()): String {
        val bytes = ByteArray(32)
        random.nextBytes(bytes)
        return b64.encodeToString(bytes)
    }

    /** SHA-256 을 base64url(패딩 없이)로. */
    fun challenge(verifier: String): String =
        b64.encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))
}

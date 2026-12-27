package app.pickleclone.protocol

import app.pickleclone.crypto.randomBytes
import app.pickleclone.crypto.sha256

/** 로그인 티켓을 가로채도 쓸 수 없게 하는 앱 쪽 비밀(PKCE 와 같은 꼴). 서버에는 해시(app_challenge)만 먼저 간다. */
object AppVerifier {
    fun newVerifier(): String = base64Url(randomBytes(32))

    /** SHA-256 을 base64url(패딩 없이)로. */
    fun challenge(verifier: String): String =
        base64Url(sha256(verifier.encodeToByteArray()))
}

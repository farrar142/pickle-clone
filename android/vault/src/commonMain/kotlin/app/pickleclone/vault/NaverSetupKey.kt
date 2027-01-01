package app.pickleclone.vault

import app.pickleclone.crypto.randomBytes

/*
 * 네이버 설정 맡기기가 만든 앱 비밀번호를 받는 한 번 쓰는 X25519 키(docs/spec/21-match-original.md §10).
 * 앱이 닫혀도 받을 수 있게 비공개 키를 휴대폰의 암호화 저장소에 잠깐 둔다.
 */

private const val SEAL_INFO = "pickle.naver.setup.v1"

class NaverSetupKey private constructor(private val privateKey: ByteArray) {
    constructor() : this(randomBytes(32))

    val publicKey: String = B64u.encode(x25519Public(privateKey))

    /** 저장소에 두는 글. */
    fun encode(): String = B64u.encode(privateKey)

    /** 서버가 잠근 글을 푼다. 다른 사용자·작업의 것이거나 깨졌으면 null. */
    fun open(enc: String, ct: String, userId: String, taskId: String): String? {
        val encBytes = B64u.decode(enc) ?: return null
        val ctBytes = B64u.decode(ct) ?: return null
        return try {
            Hpke.open(privateKey, encBytes, SEAL_INFO, "$userId\n$taskId".encodeToByteArray(), ctBytes).decodeToString()
        } catch (e: VaultCryptoException) {
            null
        }
    }

    companion object {
        fun decode(text: String): NaverSetupKey? = B64u.decode(text)?.takeIf { it.size == 32 }?.let(::NaverSetupKey)
    }
}

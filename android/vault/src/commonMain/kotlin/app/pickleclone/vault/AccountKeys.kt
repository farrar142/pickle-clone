package app.pickleclone.vault

import app.pickleclone.crypto.ed25519Public
import app.pickleclone.crypto.ed25519Sign
import app.pickleclone.crypto.randomBytes
import app.pickleclone.crypto.sha256

/**
 * MK 와 거기서 나온 키. 쓰고 나면 [close] 로 지운다. 직렬화하지 않고 저장 상태에 넣지 않는다 —
 * 남기는 것은 MK 뿐이고 [MasterKeyStore] 가 한다.
 */
class AccountKeys private constructor(
    private val signSeed: ByteArray,
    private val logPrivate: ByteArray,
    private val userKey: ByteArray,
) : AutoCloseable {
    private val signPublic = ed25519Public(signSeed)
    private val logPublic = x25519Public(logPrivate)

    /** b64u. 서버에 올리는 두 공개키. */
    val signPk: String = B64u.encode(signPublic)
    val logPk: String = B64u.encode(logPublic)

    /** `hex(SHA-256(sign_pk) 의 앞 8바이트)` */
    val keyId: String = hex(sha256(signPublic).copyOf(8))

    private var closed = false

    /** 접근 기록 이름의 `tag` 를 만드는 키. `off` 명령이 싣는다. */
    internal fun nameKey(): ByteArray = hkdf(live(userKey), "pickle.secure.v4.log-name")

    internal fun sign(context: String, message: ByteArray): ByteArray =
        ed25519Sign(live(signSeed), utf8(context) + message)

    internal fun logPrivateKey(): ByteArray = live(logPrivate)

    private fun live(key: ByteArray): ByteArray {
        check(!closed) { "지운 키를 쓸 수 없다" }
        return key
    }

    internal fun userKeyBytes(): ByteArray = live(userKey)

    override fun close() {
        closed = true
        signSeed.fill(0)
        logPrivate.fill(0)
        userKey.fill(0)
    }

    override fun toString(): String = "AccountKeys(keyId=$keyId)"

    companion object {
        const val MASTER_KEY_BYTES = 32

        fun newMasterKey(): ByteArray = randomBytes(MASTER_KEY_BYTES)

        fun derive(masterKey: ByteArray): AccountKeys {
            require(masterKey.size == MASTER_KEY_BYTES) { "MK 는 32바이트다" }
            return AccountKeys(
                hkdf(masterKey, "pickle.secure.v1.sign"),
                hkdf(masterKey, "pickle.secure.v1.log"),
                hkdf(masterKey, "pickle.secure.v1.user-key"),
            )
        }
    }
}

package app.pickleclone.vault

import app.pickleclone.crypto.constantTimeEquals
import app.pickleclone.crypto.hmacSha256
import app.pickleclone.crypto.randomBytes

/*
 * 보관함 키(MK)를 다른 기기로 옮기는 형식(docs/spec/13-multiplatform.md 「보관함 키 옮기기」).
 * 두 플랫폼이 바이트까지 같아야 하고 `schema/fixtures/vault/transfer.json` 이 그 벡터다.
 */

/** 새 기기의 일회용 X25519 키 쌍. 비공개 키는 메모리에만 두고 [close] 로 지운다. */
class TransferKeyPair internal constructor(private val privateKey: ByteArray) : AutoCloseable {
    constructor() : this(randomBytes(32))

    val publicKey: ByteArray = x25519Public(privateKey)

    private var closed = false

    internal fun privateKeyBytes(): ByteArray {
        check(!closed) { "지운 키를 쓸 수 없다" }
        return privateKey
    }

    override fun close() {
        closed = true
        privateKey.fill(0)
    }
}

/** QR 에 담는 값. 비밀 값은 없다. */
class TransferQr(val requestId: String, val userId: String, val publicKey: ByteArray) {
    fun encode(): String = listOf(HEAD, VERSION, field(requestId), field(userId), B64u.encode(publicKey)).joinToString("\n")

    companion object {
        private const val HEAD = "pickle.vault.transfer"
        private const val VERSION = "1"

        /** 옮기기 QR 이 아니면 `null`. */
        fun parse(text: String): TransferQr? {
            val lines = text.split('\n')
            if (lines.size != 5 || lines[0] != HEAD || lines[1] != VERSION) return null
            val (requestId, userId) = lines.subList(2, 4)
            if (!isField(requestId) || !isField(userId)) return null
            val publicKey = B64u.decode(lines[4])?.takeIf { it.size == 32 } ?: return null
            return TransferQr(requestId, userId, publicKey)
        }
    }
}

/** `\n` 으로 이어 붙이는 값. 줄바꿈이 들면 경계가 옮겨 간다. */
private fun isField(value: String) = value.isNotEmpty() && value.none { it == '\n' || it == '\r' } && isUtf8Text(value)

private fun field(value: String): String = value.takeIf(::isField) ?: fail(VaultCryptoException.INVALID_REQUEST)

/** 봉인한 MK. */
class SealedMasterKey(val enc: ByteArray, val ct: ByteArray)

object VaultTransfer {
    const val CHALLENGE_CHARACTERISTIC = "1a13f8c8-626e-43ef-8652-0f5f7d50350a"
    const val PROOF_CHARACTERISTIC = "287762d0-0240-4229-a395-ee0d765d58c9"
    const val SECRET_BYTES = 16
    const val PROOF_BYTES = 16
    const val CHALLENGE_BYTES = 32 + SECRET_BYTES + AEAD_TAG_BYTES

    private const val CHALLENGE_INFO = "pickle.vault.v1.transfer.ble"
    private const val MASTER_KEY_LABEL = "pickle.vault.v1.transfer"

    /** 광고하고 찾는 서비스 UUID. 요청마다 다르다. */
    fun serviceUuid(publicKey: ByteArray, requestId: String): String {
        val hex = hex(hmacSha256(publicKey, utf8("pickle.vault.v1.transfer.ble\n${field(requestId)}")).copyOf(16))
        return "${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}"
    }

    /** 가까이 있는지 확인하는 값 r. */
    fun newSecret(): ByteArray = randomBytes(SECRET_BYTES)

    /** `enc`(32)와 암호문(32). */
    fun sealChallenge(publicKey: ByteArray, requestId: String, secret: ByteArray): ByteArray =
        sealChallenge(publicKey, requestId, secret, randomBytes(32))

    internal fun sealChallenge(publicKey: ByteArray, requestId: String, secret: ByteArray, seed: ByteArray): ByteArray {
        if (secret.size != SECRET_BYTES) fail(VaultCryptoException.INVALID_REQUEST)
        val sealed = Hpke.seal(publicKey, CHALLENGE_INFO, utf8(field(requestId)), secret, seed)
        return sealed.enc + sealed.ct
    }

    /** r 을 꺼낸다. 열지 못하면 [VaultCryptoException.OPEN_FAILED]. */
    fun openChallenge(keys: TransferKeyPair, requestId: String, challenge: ByteArray): ByteArray {
        if (challenge.size != CHALLENGE_BYTES) fail(VaultCryptoException.OPEN_FAILED)
        return Hpke.open(keys.privateKeyBytes(), challenge.copyOf(32), CHALLENGE_INFO, utf8(field(requestId)), challenge.copyOfRange(32, challenge.size))
    }

    fun proof(secret: ByteArray, requestId: String): ByteArray {
        if (secret.size != SECRET_BYTES) fail(VaultCryptoException.INVALID_REQUEST)
        return hmacSha256(secret, utf8("pickle.vault.v1.transfer.proof\n${field(requestId)}")).copyOf(PROOF_BYTES)
    }

    fun proofMatches(secret: ByteArray, requestId: String, value: ByteArray): Boolean = constantTimeEquals(proof(secret, requestId), value)

    fun sealMasterKey(publicKey: ByteArray, secret: ByteArray, userId: String, requestId: String, keyId: String, masterKey: ByteArray): SealedMasterKey =
        sealMasterKey(publicKey, secret, userId, requestId, keyId, masterKey, randomBytes(32))

    internal fun sealMasterKey(
        publicKey: ByteArray,
        secret: ByteArray,
        userId: String,
        requestId: String,
        keyId: String,
        masterKey: ByteArray,
        seed: ByteArray,
    ): SealedMasterKey {
        if (masterKey.size != AccountKeys.MASTER_KEY_BYTES) fail(VaultCryptoException.INVALID_REQUEST)
        val sealed = Hpke.seal(publicKey, masterKeyInfo(secret), masterKeyAad(userId, requestId, keyId), masterKey, seed)
        return SealedMasterKey(sealed.enc, sealed.ct)
    }

    /** MK 32바이트. r·사용자·요청·`key_id` 가 다르거나 길이가 다르면 [VaultCryptoException.OPEN_FAILED]. */
    fun openMasterKey(keys: TransferKeyPair, secret: ByteArray, userId: String, requestId: String, keyId: String, sealed: SealedMasterKey): ByteArray {
        val plain = Hpke.open(keys.privateKeyBytes(), sealed.enc, masterKeyInfo(secret), masterKeyAad(userId, requestId, keyId), sealed.ct)
        if (plain.size != AccountKeys.MASTER_KEY_BYTES) {
            plain.fill(0)
            fail(VaultCryptoException.OPEN_FAILED)
        }
        return plain
    }

    private fun masterKeyInfo(secret: ByteArray): String {
        if (secret.size != SECRET_BYTES) fail(VaultCryptoException.INVALID_REQUEST)
        return "$MASTER_KEY_LABEL\n${B64u.encode(secret)}"
    }

    private fun masterKeyAad(userId: String, requestId: String, keyId: String): ByteArray =
        utf8("$MASTER_KEY_LABEL\n${field(userId)}\n${field(requestId)}\n${field(keyId)}")
}

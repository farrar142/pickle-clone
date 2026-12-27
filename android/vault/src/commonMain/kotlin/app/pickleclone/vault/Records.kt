package app.pickleclone.vault

import app.pickleclone.crypto.randomBytes
import kotlinx.serialization.Serializable

/** 노드의 암호문 기록. 서버 타입 `VaultRecord`(`@pickle/vault`)와 같다. */
@Serializable
data class VaultRecord(
    val v: Int,
    val id: String,
    val user_id: String,
    val key_id: String,
    val custody: String,
    val kind: String,
    val provider: String,
    val nonce: String,
    val ct: String,
)

enum class RecordKind(val wire: String) {
    OAUTH("oauth"),
    OAUTH_IMPORTED("oauth_imported"),
    OAUTH_HIDDEN("oauth_hidden"),
    APP_PASSWORD("app_password"),
    VAULT_PASSWORD("vault_password"),
    VAULT_TOTP("vault_totp"),
    VAULT_CARD("vault_card"),
    VAULT_SECRET("vault_secret"),
}

const val VAULT_PROVIDER = "vault"

/** `record key = HKDF(UK, salt = 기록 id 16바이트)`, ChaCha20-Poly1305, AAD 는 기록의 나머지 필드. */
object Records {
    private const val INFO = "pickle.secure.v1.record"
    private const val CUSTODY = "enclave"
    private const val PLAINTEXT_BYTES = 65_536
    private const val CT_CHARS = (4 * (PLAINTEXT_BYTES + 16) + 2) / 3
    private const val NAME_CHARS = 128
    private val KEY_ID = Regex("[0-9a-f]{16}")

    fun seal(
        keys: AccountKeys,
        userId: String,
        kind: RecordKind,
        plaintext: ByteArray,
        provider: String = VAULT_PROVIDER,
        id: ByteArray = randomBytes(16),
        nonce: ByteArray = randomBytes(12),
    ): VaultRecord = seal(keys.userKeyBytes(), keys.keyId, userId, kind.wire, plaintext, provider, id, nonce)

    internal fun seal(
        userKey: ByteArray,
        keyId: String,
        userId: String,
        kind: String,
        plaintext: ByteArray,
        provider: String,
        id: ByteArray,
        nonce: ByteArray,
    ): VaultRecord {
        if (!isValidName(userId) || !isValidName(provider) || !KEY_ID.matches(keyId) ||
            plaintext.size > PLAINTEXT_BYTES || id.size != 16 || nonce.size != 12
        ) {
            fail(VaultCryptoException.RECORD_INVALID)
        }
        val record = VaultRecord(1, B64u.encode(id), userId, keyId, CUSTODY, kind, provider, B64u.encode(nonce), "")
        val key = hkdf(userKey, INFO, id)
        try {
            return record.copy(ct = B64u.encode(chacha(true, key, nonce, aad(record), plaintext)))
        } finally {
            key.fill(0)
        }
    }

    /** 평문을 돌려준다. 다 쓰면 `fill(0)` 한다. */
    fun open(keys: AccountKeys, record: VaultRecord): ByteArray = open(keys.userKeyBytes(), record)

    internal fun open(userKey: ByteArray, record: VaultRecord): ByteArray {
        val invalid = VaultCryptoException.RECORD_INVALID
        if (record.v != 1) fail(VaultCryptoException.UNSUPPORTED_VERSION)
        if (record.ct.length > CT_CHARS || !KEY_ID.matches(record.key_id) || record.custody != CUSTODY ||
            !isValidName(record.user_id) || !isValidName(record.kind) || !isValidName(record.provider)
        ) {
            fail(invalid)
        }
        val id = B64u.decode(record.id, 16, invalid)
        val nonce = B64u.decode(record.nonce, 12, invalid)
        val ct = B64u.decode(record.ct) ?: fail(invalid)
        val key = hkdf(userKey, INFO, id)
        return try {
            chacha(false, key, nonce, aad(record), ct)
        } catch (_: VaultCryptoException) {
            fail(invalid)
        } finally {
            key.fill(0)
        }
    }

    private fun aad(record: VaultRecord): ByteArray =
        "$INFO\n1\n${record.id}\n${record.user_id}\n${record.key_id}\n${record.custody}\n${record.kind}\n${record.provider}"
            .let(::utf8)

    private fun isValidName(text: String): Boolean =
        text.isNotEmpty() && isUtf8Text(text) && text.count { !it.isLowSurrogate() } <= NAME_CHARS && text.none { it <= '\u001f' }
}

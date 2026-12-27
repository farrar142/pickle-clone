package app.pickleclone.storage

import app.pickleclone.crypto.chacha20Poly1305
import app.pickleclone.crypto.randomBytes
import kotlin.io.encoding.Base64

/** ChaCha20-Poly1305. 값 앞에 무작위 nonce 를 붙여 base64 로 낸다. [key] 가 던지면 그대로 던진다. */
class ChaChaBox(private val key: () -> ByteArray) : SecretBox {
    override fun seal(plain: String): String {
        val nonce = randomBytes(NONCE_BYTES)
        return withKey { Base64.encode(nonce + checkNotNull(chacha20Poly1305(true, it, nonce, EMPTY, plain.encodeToByteArray()))) }
    }

    override fun open(sealed: String): String? {
        val raw = try {
            Base64.decode(sealed)
        } catch (_: IllegalArgumentException) {
            return null
        }
        if (raw.size < NONCE_BYTES) return null
        return withKey { chacha20Poly1305(false, it, raw.copyOf(NONCE_BYTES), EMPTY, raw.copyOfRange(NONCE_BYTES, raw.size)) }?.decodeToString()
    }

    private fun <R> withKey(block: (ByteArray) -> R): R {
        val bytes = key()
        try {
            return block(bytes)
        } finally {
            bytes.fill(0)
        }
    }

    private companion object {
        const val NONCE_BYTES = 12
        val EMPTY = ByteArray(0)
    }
}

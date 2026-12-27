package app.pickleclone.vault

import app.pickleclone.crypto.chacha20Poly1305
import app.pickleclone.crypto.randomBytes

/** ChaCha20-Poly1305 로 감싼다. 결과는 `nonce(12) || 암호문`. [key] 가 준 배열은 쓰고 0 으로 채운다. */
class ChaChaKeyWrapper(private val key: () -> ByteArray) : KeyWrapper {
    override fun wrap(plaintext: ByteArray, aad: ByteArray): ByteArray {
        val nonce = randomBytes(NONCE_BYTES)
        return nonce + seal(true, nonce, aad, plaintext)
    }

    override fun unwrap(wrapped: ByteArray, aad: ByteArray): ByteArray {
        if (wrapped.size < NONCE_BYTES) fail(VaultCryptoException.OPEN_FAILED)
        return seal(false, wrapped.copyOf(NONCE_BYTES), aad, wrapped.copyOfRange(NONCE_BYTES, wrapped.size))
    }

    private fun seal(encrypt: Boolean, nonce: ByteArray, aad: ByteArray, input: ByteArray): ByteArray {
        val bytes = key()
        try {
            return chacha20Poly1305(encrypt, bytes, nonce, aad, input) ?: fail(VaultCryptoException.OPEN_FAILED)
        } finally {
            bytes.fill(0)
        }
    }

    private companion object {
        const val NONCE_BYTES = 12
    }
}

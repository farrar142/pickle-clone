package app.pickleclone.vault

/*
 * 보관함만 쓰는 플랫폼 연산(androidMain 은 BouncyCastle·JCA, iosMain 은 OpenSSL libcrypto). Ed25519·SHA-256·HMAC·난수는 `crypto` 모듈에 있다. 어느 입력을 거절하는지는
 * 두 플랫폼이 같아야 해서 판정은 여기에 두고, `platform…` 은 판정을 지난 값만 받는다.
 */

/** HKDF-SHA256, 32바이트. 빈 salt 는 길이 0. */
internal expect fun hkdf(ikm: ByteArray, info: String, salt: ByteArray = ByteArray(0)): ByteArray

/** ChaCha20-Poly1305. 열지 못하면 [VaultCryptoException.OPEN_FAILED]. */
internal expect fun chacha(encrypt: Boolean, key: ByteArray, nonce: ByteArray, aad: ByteArray, input: ByteArray): ByteArray

internal expect fun x25519Public(privateKey: ByteArray): ByteArray

internal class Sealed(val enc: ByteArray, val ct: ByteArray)

/** HPKE(RFC 9180) base 모드, X25519·HKDF-SHA256·ChaCha20-Poly1305, 한 봉인에 한 메시지. */
internal object Hpke {
    /** `seed` 는 임시 키의 32바이트 재료다. 봉인마다 새 무작위 값이어야 한다(벡터 시험만 고정한다). */
    fun seal(recipientPublic: ByteArray, info: String, aad: ByteArray, plaintext: ByteArray, seed: ByteArray): Sealed {
        if (recipientPublic.size != 32 || plaintext.isEmpty()) fail(VaultCryptoException.INVALID_REQUEST)
        return platformHpkeSeal(recipientPublic, utf8(info), aad, plaintext, seed) ?: fail(VaultCryptoException.INVALID_REQUEST)
    }

    fun open(recipientPrivate: ByteArray, enc: ByteArray, info: String, aad: ByteArray, ct: ByteArray): ByteArray {
        if (enc.size != 32 || ct.size <= AEAD_TAG_BYTES) fail(VaultCryptoException.OPEN_FAILED)
        return platformHpkeOpen(recipientPrivate, enc, utf8(info), aad, ct) ?: fail(VaultCryptoException.OPEN_FAILED)
    }
}

internal const val AEAD_TAG_BYTES = 16

/** 받는 키를 쓸 수 없으면 `null`. */
internal expect fun platformHpkeSeal(recipientPublic: ByteArray, info: ByteArray, aad: ByteArray, plaintext: ByteArray, seed: ByteArray): Sealed?

/** 열지 못하면 `null`. */
internal expect fun platformHpkeOpen(recipientPrivate: ByteArray, enc: ByteArray, info: ByteArray, aad: ByteArray, ct: ByteArray): ByteArray?

package kr.co.sandcorp.pickle.vault

import java.security.MessageDigest
import java.security.SecureRandom
import org.bouncycastle.crypto.InvalidCipherTextException
import org.bouncycastle.crypto.digests.SHA256Digest
import org.bouncycastle.crypto.generators.HKDFBytesGenerator
import org.bouncycastle.crypto.hpke.HPKE
import org.bouncycastle.crypto.modes.ChaCha20Poly1305
import org.bouncycastle.crypto.params.AEADParameters
import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.params.HKDFParameters
import org.bouncycastle.crypto.params.KeyParameter
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer

fun randomBytes(size: Int): ByteArray = ByteArray(size).also { SecureRandom().nextBytes(it) }

internal fun sha256(bytes: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(bytes)

/** HKDF-SHA256, 32바이트. 빈 salt 는 길이 0. */
internal fun hkdf(ikm: ByteArray, info: String, salt: ByteArray = ByteArray(0)): ByteArray {
    val generator = HKDFBytesGenerator(SHA256Digest())
    generator.init(HKDFParameters(ikm, salt, info.toByteArray(Charsets.UTF_8)))
    return ByteArray(32).also { generator.generateBytes(it, 0, it.size) }
}

internal fun chacha(encrypt: Boolean, key: ByteArray, nonce: ByteArray, aad: ByteArray, input: ByteArray): ByteArray {
    val cipher = ChaCha20Poly1305()
    cipher.init(encrypt, AEADParameters(KeyParameter(key), 128, nonce, aad))
    val output = ByteArray(cipher.getOutputSize(input.size))
    val written = cipher.processBytes(input, 0, input.size, output, 0)
    try {
        cipher.doFinal(output, written)
    } catch (_: InvalidCipherTextException) {
        output.fill(0)
        fail(VaultCryptoException.OPEN_FAILED)
    }
    return output
}

internal fun ed25519Sign(seed: ByteArray, message: ByteArray): ByteArray {
    val signer = Ed25519Signer()
    signer.init(true, Ed25519PrivateKeyParameters(seed, 0))
    signer.update(message, 0, message.size)
    return signer.generateSignature()
}

internal fun ed25519Public(seed: ByteArray): ByteArray = Ed25519PrivateKeyParameters(seed, 0).generatePublicKey().encoded

internal fun ed25519Verify(publicKey: ByteArray, message: ByteArray, signature: ByteArray): Boolean {
    if (publicKey.size != 32 || signature.size != 64) return false
    val key = try {
        Ed25519PublicKeyParameters(publicKey, 0)
    } catch (_: IllegalArgumentException) {
        return false
    }
    val signer = Ed25519Signer()
    signer.init(false, key)
    signer.update(message, 0, message.size)
    return signer.verifySignature(signature)
}

internal fun x25519Public(privateKey: ByteArray): ByteArray = X25519PrivateKeyParameters(privateKey, 0).generatePublicKey().encoded

/** HPKE(RFC 9180) base 모드, X25519·HKDF-SHA256·ChaCha20-Poly1305, 한 봉인에 한 메시지. */
internal object Hpke {
    private fun suite() = HPKE(HPKE.mode_base, HPKE.kem_X25519_SHA256, HPKE.kdf_HKDF_SHA256, HPKE.aead_CHACHA20_POLY1305)

    class Sealed(val enc: ByteArray, val ct: ByteArray)

    /** `seed` 는 임시 키의 32바이트 재료다. 봉인마다 새 무작위 값이어야 한다(벡터 시험만 고정한다). */
    fun seal(recipientPublic: ByteArray, info: String, aad: ByteArray, plaintext: ByteArray, seed: ByteArray): Sealed {
        val hpke = suite()
        val context = hpke.setupBaseS(hpke.deserializePublicKey(recipientPublic), info.toByteArray(Charsets.UTF_8), hpke.deriveKeyPair(seed))
        return Sealed(context.encapsulation, context.seal(aad, plaintext))
    }

    fun open(recipientPrivate: ByteArray, enc: ByteArray, info: String, aad: ByteArray, ct: ByteArray): ByteArray =
        try {
            val hpke = suite()
            val pair = hpke.deserializePrivateKey(recipientPrivate, x25519Public(recipientPrivate))
            hpke.setupBaseR(enc, pair, info.toByteArray(Charsets.UTF_8)).open(aad, ct)
        } catch (_: Exception) {
            fail(VaultCryptoException.OPEN_FAILED)
        }
}

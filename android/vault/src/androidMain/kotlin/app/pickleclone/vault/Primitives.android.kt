package app.pickleclone.vault

import org.bouncycastle.crypto.InvalidCipherTextException
import org.bouncycastle.crypto.digests.SHA256Digest
import org.bouncycastle.crypto.generators.HKDFBytesGenerator
import org.bouncycastle.crypto.hpke.HPKE
import org.bouncycastle.crypto.modes.ChaCha20Poly1305
import org.bouncycastle.crypto.params.AEADParameters
import org.bouncycastle.crypto.params.HKDFParameters
import org.bouncycastle.crypto.params.KeyParameter
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters

internal actual fun hkdf(ikm: ByteArray, info: String, salt: ByteArray): ByteArray {
    val generator = HKDFBytesGenerator(SHA256Digest())
    generator.init(HKDFParameters(ikm, salt, info.toByteArray(Charsets.UTF_8)))
    return ByteArray(32).also { generator.generateBytes(it, 0, it.size) }
}

internal actual fun chacha(encrypt: Boolean, key: ByteArray, nonce: ByteArray, aad: ByteArray, input: ByteArray): ByteArray {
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

internal actual fun x25519Public(privateKey: ByteArray): ByteArray = X25519PrivateKeyParameters(privateKey, 0).generatePublicKey().encoded

private fun suite() = HPKE(HPKE.mode_base, HPKE.kem_X25519_SHA256, HPKE.kdf_HKDF_SHA256, HPKE.aead_CHACHA20_POLY1305)

internal actual fun platformHpkeSeal(recipientPublic: ByteArray, info: ByteArray, aad: ByteArray, plaintext: ByteArray, seed: ByteArray): Sealed? =
    try {
        val hpke = suite()
        val context = hpke.setupBaseS(hpke.deserializePublicKey(recipientPublic), info, hpke.deriveKeyPair(seed))
        Sealed(context.encapsulation, context.seal(aad, plaintext))
    } catch (_: Exception) {
        null
    }

internal actual fun platformHpkeOpen(recipientPrivate: ByteArray, enc: ByteArray, info: ByteArray, aad: ByteArray, ct: ByteArray): ByteArray? =
    try {
        val hpke = suite()
        val pair = hpke.deserializePrivateKey(recipientPrivate, x25519Public(recipientPrivate))
        hpke.setupBaseR(enc, pair, info).open(aad, ct)
    } catch (_: Exception) {
        null
    }

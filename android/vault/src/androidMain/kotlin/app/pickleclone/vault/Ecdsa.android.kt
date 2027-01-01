package app.pickleclone.vault

import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec

internal actual fun platformEcdsaVerify(spki: ByteArray, hashBits: Int, message: ByteArray, derSignature: ByteArray): Boolean =
    try {
        Signature.getInstance("SHA${hashBits}withECDSA").run {
            initVerify(KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(spki)))
            update(message)
            verify(derSignature)
        }
    } catch (_: Exception) {
        false
    }

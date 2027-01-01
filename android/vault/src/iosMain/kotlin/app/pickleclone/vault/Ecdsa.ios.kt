@file:OptIn(kotlinx.cinterop.UnsafeNumber::class)

package app.pickleclone.vault

import app.pickleclone.crypto.pointer
import kotlinx.cinterop.*
import libcrypto.*

internal actual fun platformEcdsaVerify(spki: ByteArray, hashBits: Int, message: ByteArray, derSignature: ByteArray): Boolean = memScoped {
    if (message.isEmpty() || derSignature.isEmpty()) return false
    val key = spki.pointer { bytes ->
        val at = alloc<CPointerVar<UByteVar>> { value = bytes }
        d2i_PUBKEY(null, at.ptr, spki.size.convert())
    } ?: return false
    val context = checkNotNull(EVP_MD_CTX_new())
    try {
        val digest = if (hashBits == 384) EVP_sha384() else EVP_sha256()
        if (EVP_DigestVerifyInit(context, null, digest, null, key) != 1) return false
        derSignature.pointer { sig ->
            message.pointer { data -> EVP_DigestVerify(context, sig, derSignature.size.convert(), data, message.size.convert()) }
        } == 1
    } finally {
        EVP_MD_CTX_free(context)
        EVP_PKEY_free(key)
    }
}

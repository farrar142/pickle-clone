@file:OptIn(kotlinx.cinterop.UnsafeNumber::class)

package app.pickleclone.crypto

import kotlinx.cinterop.*
import libcrypto.*
import platform.Security.SecRandomCopyBytes
import platform.Security.errSecSuccess
import platform.Security.kSecRandomDefault
import platform.posix.size_tVar

actual fun randomBytes(size: Int): ByteArray = ByteArray(size).also { bytes ->
    if (size > 0) bytes.pointer { check(SecRandomCopyBytes(kSecRandomDefault, size.convert(), it) == errSecSuccess) }
}

actual fun sha256(bytes: ByteArray): ByteArray = ByteArray(32).also { out ->
    bytes.pointer { data -> out.pointer { md -> ok(EVP_Digest(data, bytes.size.convert(), md, null, EVP_sha256(), null)) } }
}

internal actual fun platformHmacSha256(key: ByteArray, message: ByteArray): ByteArray = ByteArray(32).also { out ->
    key.pointer { k ->
        message.pointer { m ->
            out.pointer { md ->
                checkNotNull(EVP_Q_mac(null, "HMAC", null, "SHA256", null, k, key.size.convert(), m, message.size.convert(), md, 32.convert(), null))
            }
        }
    }
}

actual fun constantTimeEquals(a: ByteArray, b: ByteArray): Boolean =
    a.size == b.size && a.pointer { x -> b.pointer { y -> CRYPTO_memcmp(x, y, a.size.convert()) == 0 } }

internal actual fun platformEd25519Sign(seed: ByteArray, message: ByteArray): ByteArray = memScoped {
    privateKey(EVP_PKEY_ED25519, seed).use { key ->
        val context = checkNotNull(EVP_MD_CTX_new())
        try {
            val length = alloc<size_tVar> { value = 64.convert() }
            val signature = ByteArray(64)
            ok(EVP_DigestSignInit(context, null, null, null, key))
            signature.pointer { s -> message.pointer { m -> ok(EVP_DigestSign(context, s, length.ptr, m, message.size.convert())) } }
            signature
        } finally {
            EVP_MD_CTX_free(context)
        }
    }
}

internal actual fun platformEd25519Public(seed: ByteArray): ByteArray = privateKey(EVP_PKEY_ED25519, seed).use(::rawPublic)

internal actual fun platformEd25519Verify(publicKey: ByteArray, message: ByteArray, signature: ByteArray): Boolean {
    val key = publicKey.pointer { EVP_PKEY_new_raw_public_key(EVP_PKEY_ED25519, null, it, 32.convert()) } ?: return false
    return key.use {
        val context = checkNotNull(EVP_MD_CTX_new())
        try {
            EVP_DigestVerifyInit(context, null, null, null, key) == 1 &&
                signature.pointer { s -> message.pointer { m -> EVP_DigestVerify(context, s, 64.convert(), m, message.size.convert()) == 1 } }
        } finally {
            EVP_MD_CTX_free(context)
        }
    }
}

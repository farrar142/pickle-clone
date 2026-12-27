@file:OptIn(kotlinx.cinterop.UnsafeNumber::class)

package app.pickleclone.crypto

import kotlinx.cinterop.*
import libcrypto.*

private const val TAG_BYTES = 16

/** 결과는 `암호문 || tag`. 열 수 없으면 null. `vault` 와 `storage` 의 iosMain 이 쓴다. */
fun chacha20Poly1305(encrypt: Boolean, key: ByteArray, nonce: ByteArray, aad: ByteArray, input: ByteArray): ByteArray? = memScoped {
    require(key.size == 32 && nonce.size == 12)
    if (!encrypt && input.size < TAG_BYTES) return null
    val context = checkNotNull(EVP_CIPHER_CTX_new())
    try {
        val written = alloc<IntVar>()
        val bodySize = if (encrypt) input.size else input.size - TAG_BYTES
        val output = ByteArray(if (encrypt) input.size + TAG_BYTES else bodySize)
        // 길이 0 인 출력에도 자리가 필요하다.
        val scratch = ByteArray(bodySize + TAG_BYTES)
        key.pointer { k ->
            nonce.pointer { n -> ok(EVP_CipherInit_ex(context, EVP_chacha20_poly1305(), null, k, n, if (encrypt) 1 else 0)) }
        }
        aad.pointer { ok(EVP_CipherUpdate(context, null, written.ptr, it, aad.size)) }
        input.pointer { data ->
            scratch.pointer { out ->
                if (bodySize > 0) ok(EVP_CipherUpdate(context, out, written.ptr, data, bodySize))
                if (!encrypt) ok(EVP_CIPHER_CTX_ctrl(context, EVP_CTRL_AEAD_SET_TAG, TAG_BYTES, data + bodySize))
                val rest = alloc<IntVar>()
                if (EVP_CipherFinal_ex(context, out + bodySize, rest.ptr) != 1) {
                    scratch.fill(0)
                    return null
                }
                if (encrypt) ok(EVP_CIPHER_CTX_ctrl(context, EVP_CTRL_AEAD_GET_TAG, TAG_BYTES, out + bodySize))
            }
        }
        scratch.copyInto(output, 0, 0, output.size)
        scratch.fill(0)
        output
    } finally {
        EVP_CIPHER_CTX_free(context)
    }
}

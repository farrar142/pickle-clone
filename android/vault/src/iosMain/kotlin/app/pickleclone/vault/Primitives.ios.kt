@file:OptIn(kotlinx.cinterop.UnsafeNumber::class)

package app.pickleclone.vault

import app.pickleclone.crypto.ok
import app.pickleclone.crypto.pointer
import app.pickleclone.crypto.privateKey
import app.pickleclone.crypto.rawPublic
import app.pickleclone.crypto.use
import kotlinx.cinterop.*
import libcrypto.*
import platform.posix.size_tVar

internal actual fun hkdf(ikm: ByteArray, info: String, salt: ByteArray): ByteArray = memScoped {
    val context = checkNotNull(EVP_PKEY_CTX_new_id(EVP_PKEY_HKDF, null))
    try {
        val out = ByteArray(32)
        val length = alloc<size_tVar> { value = 32.convert() }
        val infoBytes = info.encodeToByteArray()
        ok(EVP_PKEY_derive_init(context))
        ok(EVP_PKEY_CTX_set_hkdf_md(context, EVP_sha256()))
        if (salt.isNotEmpty()) salt.pointer { ok(EVP_PKEY_CTX_set1_hkdf_salt(context, it, salt.size)) }
        ikm.pointer { ok(EVP_PKEY_CTX_set1_hkdf_key(context, it, ikm.size)) }
        infoBytes.pointer { ok(EVP_PKEY_CTX_add1_hkdf_info(context, it, infoBytes.size)) }
        out.pointer { ok(EVP_PKEY_derive(context, it, length.ptr)) }
        out
    } finally {
        EVP_PKEY_CTX_free(context) // 안의 ikm 사본을 지우고 해제한다.
    }
}

internal actual fun chacha(encrypt: Boolean, key: ByteArray, nonce: ByteArray, aad: ByteArray, input: ByteArray): ByteArray = memScoped {
    require(key.size == 32 && nonce.size == 12)
    if (!encrypt && input.size < AEAD_TAG_BYTES) fail(VaultCryptoException.OPEN_FAILED)
    val context = checkNotNull(EVP_CIPHER_CTX_new())
    try {
        val written = alloc<IntVar>()
        val bodySize = if (encrypt) input.size else input.size - AEAD_TAG_BYTES
        val output = ByteArray(if (encrypt) input.size + AEAD_TAG_BYTES else bodySize)
        // 길이 0 인 출력에도 자리가 필요하다.
        val scratch = ByteArray(bodySize + AEAD_TAG_BYTES)
        key.pointer { k ->
            nonce.pointer { n -> ok(EVP_CipherInit_ex(context, EVP_chacha20_poly1305(), null, k, n, if (encrypt) 1 else 0)) }
        }
        aad.pointer { ok(EVP_CipherUpdate(context, null, written.ptr, it, aad.size)) }
        input.pointer { data ->
            scratch.pointer { out ->
                if (bodySize > 0) ok(EVP_CipherUpdate(context, out, written.ptr, data, bodySize))
                if (!encrypt) ok(EVP_CIPHER_CTX_ctrl(context, EVP_CTRL_AEAD_SET_TAG, AEAD_TAG_BYTES, data + bodySize))
                val rest = alloc<IntVar>()
                if (EVP_CipherFinal_ex(context, out + bodySize, rest.ptr) != 1) {
                    scratch.fill(0)
                    fail(VaultCryptoException.OPEN_FAILED)
                }
                if (encrypt) ok(EVP_CIPHER_CTX_ctrl(context, EVP_CTRL_AEAD_GET_TAG, AEAD_TAG_BYTES, out + bodySize))
            }
        }
        scratch.copyInto(output, 0, 0, output.size)
        scratch.fill(0)
        output
    } finally {
        EVP_CIPHER_CTX_free(context)
    }
}

internal actual fun x25519Public(privateKey: ByteArray): ByteArray = privateKey(EVP_PKEY_X25519, privateKey).use(::rawPublic)

private fun <R> withHpke(role: Int, block: MemScope.(CPointer<OSSL_HPKE_CTX>) -> R): R = memScoped {
    val suite = cValue<OSSL_HPKE_SUITE> {
        kem_id = OSSL_HPKE_KEM_ID_X25519.convert()
        kdf_id = OSSL_HPKE_KDF_ID_HKDF_SHA256.convert()
        aead_id = OSSL_HPKE_AEAD_ID_CHACHA_POLY1305.convert()
    }
    val context = checkNotNull(OSSL_HPKE_CTX_new(OSSL_HPKE_MODE_BASE, suite, role, null, null))
    try {
        block(context)
    } finally {
        OSSL_HPKE_CTX_free(context)
    }
}

internal actual fun platformHpkeSeal(recipientPublic: ByteArray, info: ByteArray, aad: ByteArray, plaintext: ByteArray, seed: ByteArray): Sealed? =
    withHpke(OSSL_HPKE_ROLE_SENDER) { context ->
        val enc = ByteArray(32)
        val ct = ByteArray(plaintext.size + AEAD_TAG_BYTES)
        val encLength = alloc<size_tVar> { value = enc.size.convert() }
        val ctLength = alloc<size_tVar> { value = ct.size.convert() }
        // BouncyCastle 의 deriveKeyPair(seed) 와 같은 RFC 9180 DeriveKeyPair.
        seed.pointer { ok(OSSL_HPKE_CTX_set1_ikme(context, it, seed.size.convert())) }
        val encapped = enc.pointer { e ->
            recipientPublic.pointer { pub ->
                info.pointer { i -> OSSL_HPKE_encap(context, e, encLength.ptr, pub, recipientPublic.size.convert(), i, info.size.convert()) }
            }
        }
        val sealed = encapped == 1 && ct.pointer { c ->
            aad.pointer { a ->
                plaintext.pointer { p -> OSSL_HPKE_seal(context, c, ctLength.ptr, a, aad.size.convert(), p, plaintext.size.convert()) == 1 }
            }
        }
        if (sealed) Sealed(enc, ct) else null
    }

internal actual fun platformHpkeOpen(recipientPrivate: ByteArray, enc: ByteArray, info: ByteArray, aad: ByteArray, ct: ByteArray): ByteArray? =
    privateKey(EVP_PKEY_X25519, recipientPrivate).use { key ->
        withHpke(OSSL_HPKE_ROLE_RECEIVER) { context ->
            val plain = ByteArray(ct.size - AEAD_TAG_BYTES)
            val length = alloc<size_tVar> { value = plain.size.convert() }
            val decapped = enc.pointer { e ->
                info.pointer { i -> OSSL_HPKE_decap(context, e, enc.size.convert(), key, i, info.size.convert()) }
            }
            val opened = decapped == 1 && plain.pointer { p ->
                aad.pointer { a ->
                    ct.pointer { c -> OSSL_HPKE_open(context, p, length.ptr, a, aad.size.convert(), c, ct.size.convert()) == 1 }
                }
            }
            if (!opened) plain.fill(0)
            plain.takeIf { opened }
        }
    }

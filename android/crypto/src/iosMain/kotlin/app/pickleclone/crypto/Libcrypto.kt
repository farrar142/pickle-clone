@file:OptIn(kotlinx.cinterop.UnsafeNumber::class)

package app.pickleclone.crypto

import kotlinx.cinterop.*
import libcrypto.*
import platform.posix.size_tVar

/* `vault` 의 iosMain 도 쓰는 libcrypto 도우미. */

/** 배열을 옮기지 않고 그 자리를 넘긴다(복사본이 생기지 않는다). 빈 배열은 길이 0 짜리 자리를 준다. */
inline fun <R> ByteArray.pointer(block: (CPointer<UByteVar>) -> R): R =
    if (isEmpty()) ByteArray(1).usePinned { block(it.addressOf(0).reinterpret()) }
    else usePinned { block(it.addressOf(0).reinterpret()) }

fun ok(result: Int) = check(result == 1) { "libcrypto 호출 실패" }

fun privateKey(type: Int, raw: ByteArray): CPointer<EVP_PKEY> {
    require(raw.size == 32)
    return raw.pointer { checkNotNull(EVP_PKEY_new_raw_private_key(type, null, it, 32.convert())) }
}

/** `EVP_PKEY_free` 는 안의 개인 키를 지우고 해제한다. */
inline fun <R> CPointer<EVP_PKEY>.use(block: (CPointer<EVP_PKEY>) -> R): R =
    try {
        block(this)
    } finally {
        EVP_PKEY_free(this)
    }

fun rawPublic(key: CPointer<EVP_PKEY>): ByteArray = memScoped {
    val length = alloc<size_tVar> { value = 32.convert() }
    ByteArray(32).also { out -> out.pointer { ok(EVP_PKEY_get_raw_public_key(key, it, length.ptr)) } }
}

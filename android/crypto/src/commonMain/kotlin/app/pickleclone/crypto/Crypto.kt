package app.pickleclone.crypto

/*
 * `protocol` 과 `vault` 가 함께 쓰는 연산(androidMain 은 BouncyCastle·Tink·JCA, iosMain 은 OpenSSL libcrypto).
 * 두 플랫폼은 같은 입력을 같게 받고 같게 거절한다.
 */

expect fun randomBytes(size: Int): ByteArray

expect fun sha256(bytes: ByteArray): ByteArray

/** 빈 `key` 는 받지 않는다. */
fun hmacSha256(key: ByteArray, message: ByteArray): ByteArray {
    require(key.isNotEmpty())
    return platformHmacSha256(key, message)
}

internal expect fun platformHmacSha256(key: ByteArray, message: ByteArray): ByteArray

expect fun constantTimeEquals(a: ByteArray, b: ByteArray): Boolean

/** `seed` 는 32바이트 개인 키. */
fun ed25519Sign(seed: ByteArray, message: ByteArray): ByteArray {
    require(seed.size == 32)
    return platformEd25519Sign(seed, message)
}

fun ed25519Public(seed: ByteArray): ByteArray {
    require(seed.size == 32)
    return platformEd25519Public(seed)
}

internal expect fun platformEd25519Sign(seed: ByteArray, message: ByteArray): ByteArray

internal expect fun platformEd25519Public(seed: ByteArray): ByteArray

/** `publicKey` 는 32바이트, `signature` 는 64바이트. */
fun ed25519Verify(publicKey: ByteArray, message: ByteArray, signature: ByteArray): Boolean =
    publicKey.size == 32 && signature.size == 64 && publicKey.toHexString() !in REFUSED_ED25519_KEYS &&
        platformEd25519Verify(publicKey, message, signature)

internal expect fun platformEd25519Verify(publicKey: ByteArray, message: ByteArray, signature: ByteArray): Boolean

/** 차수가 8 이하인 점의 모든 표기. */
private val REFUSED_ED25519_KEYS = setOf(
    "0100000000000000000000000000000000000000000000000000000000000000",
    "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
    "0100000000000000000000000000000000000000000000000000000000000080",
    "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
    "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
    "0000000000000000000000000000000000000000000000000000000000000080",
    "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
    "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
    "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
    "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
    "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85",
    "0000000000000000000000000000000000000000000000000000000000000000",
    "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
    "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa",
)

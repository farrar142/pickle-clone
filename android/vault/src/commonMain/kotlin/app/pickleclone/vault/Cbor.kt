package app.pickleclone.vault

/*
 * 증명 문서를 읽을 만큼의 CBOR(RFC 8949). 정수·바이트열·글·배열·맵·참거짓·null 만 읽고 나머지는 거절한다.
 * 배열과 맵은 길이를 정하지 않은 꼴도 읽는다(Nitro Secure Module 이 그렇게 쓴다).
 */

private const val MAX_DEPTH = 16
private const val MAX_ITEMS = 256
private const val COSE_SIGN1_TAG = 0xd2

/** 읽은 값: `Long`, `ByteArray`, `String`, `List<Any?>`, `Map<Any?, Any?>`, `Boolean`, `null`. 읽지 못하면 [VaultCryptoException]. */
internal fun cborDecode(bytes: ByteArray): Any? {
    val reader = CborReader(bytes)
    if (bytes.isNotEmpty() && (bytes[0].toInt() and 0xff) == COSE_SIGN1_TAG) reader.at = 1
    val value = reader.item(0)
    if (reader.at != bytes.size) reader.bad()
    return value
}

private class CborReader(val bytes: ByteArray) {
    var at = 0

    fun bad(): Nothing = fail(VaultCryptoException.INVALID_REQUEST)

    private fun need(count: Long) {
        if (count > bytes.size - at) bad()
    }

    private fun next(): Int {
        need(1)
        return bytes[at++].toInt() and 0xff
    }

    private fun argument(additional: Int): Long {
        if (additional < 24) return additional.toLong()
        if (additional > 27) bad()
        var value = 0L
        repeat(1 shl (additional - 24)) {
            if (value > Long.MAX_VALUE shr 8) bad()
            value = (value shl 8) or next().toLong()
        }
        return value
    }

    private fun atBreak(): Boolean {
        need(1)
        if ((bytes[at].toInt() and 0xff) != 0xff) return false
        at++
        return true
    }

    fun item(depth: Int): Any? {
        if (depth > MAX_DEPTH) bad()
        val initial = next()
        val major = initial shr 5
        val additional = initial and 31
        return when (major) {
            0 -> argument(additional)
            1 -> -1 - argument(additional)
            2, 3 -> {
                val length = argument(additional)
                need(length)
                val slice = bytes.copyOfRange(at, at + length.toInt())
                at += length.toInt()
                if (major == 2) slice else runCatching { slice.decodeToString(throwOnInvalidSequence = true) }.getOrNull() ?: bad()
            }
            4, 5 -> {
                val count = if (additional == 31) -1L else argument(additional)
                val list = mutableListOf<Any?>()
                val map = LinkedHashMap<Any?, Any?>()
                var read = 0L
                while (if (count < 0) !atBreak() else read < count) {
                    if (read >= MAX_ITEMS) bad()
                    if (major == 4) {
                        list += item(depth + 1)
                    } else {
                        val key = item(depth + 1)
                        // 열쇠는 정수와 글뿐이고 두 번 나오지 않는다.
                        if ((key !is Long && key !is String) || key in map) bad()
                        map[key] = item(depth + 1)
                    }
                    read++
                }
                if (major == 4) list else map
            }
            7 -> when (additional) {
                20 -> false
                21 -> true
                22 -> null
                else -> bad()
            }
            else -> bad()
        }
    }
}

private fun cborByteString(bytes: ByteArray): ByteArray {
    val n = bytes.size
    val head = when {
        n < 24 -> byteArrayOf((0x40 or n).toByte())
        n < 256 -> byteArrayOf(0x58, n.toByte())
        n < 65536 -> byteArrayOf(0x59, (n shr 8).toByte(), n.toByte())
        else -> byteArrayOf(0x5a, (n ushr 24).toByte(), (n shr 16).toByte(), (n shr 8).toByte(), n.toByte())
    }
    return head + bytes
}

/** COSE_Sign1 의 서명이 덮는 바이트: `["Signature1", protected, h'', payload]`. */
internal fun coseSignedBytes(protectedHeader: ByteArray, payload: ByteArray): ByteArray =
    byteArrayOf(0x84.toByte(), 0x6a) + "Signature1".encodeToByteArray() +
        cborByteString(protectedHeader) + byteArrayOf(0x40) + cborByteString(payload)

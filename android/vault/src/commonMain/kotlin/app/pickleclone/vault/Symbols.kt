package app.pickleclone.vault

/**
 * 기호(So·Sk), 변형 선택자, ZWJ, 그림 문자 영역(U+1F000~1FAFF)을 뺀다. 정규식으로 쓰지 않는 까닭은
 * Kotlin/Native 의 엔진이 `\x{…}` 를 읽지 못하고 `\p{So}` 로 BMP 밖 이모지를 잡지 못해서다.
 * BMP 밖은 범주를 보지 않고 위 영역만 빼므로, 음악 기호(U+1D11E 등) 같은 다른 영역의 기호는 남는다.
 */
fun String.withoutSymbols(): String {
    val out = StringBuilder(length)
    var i = 0
    while (i < length) {
        val c = this[i]
        if (c.isHighSurrogate() && i + 1 < length && this[i + 1].isLowSurrogate()) {
            val point = 0x10000 + ((c.code - 0xD800) shl 10) + (this[i + 1].code - 0xDC00)
            if (point !in PICTOGRAPHS) out.append(c).append(this[i + 1])
            i += 2
        } else {
            val symbol = c.category == CharCategory.OTHER_SYMBOL || c.category == CharCategory.MODIFIER_SYMBOL
            if (!symbol && c != '\uFE0F' && c != '\u200D') out.append(c)
            i++
        }
    }
    return out.toString()
}

private val PICTOGRAPHS = 0x1F000..0x1FAFF

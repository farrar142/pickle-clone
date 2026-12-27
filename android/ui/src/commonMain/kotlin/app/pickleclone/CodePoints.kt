package app.pickleclone

/** 글자 수는 code point 로 센다. 짝이 없는 surrogate 는 한 글자다. */
internal fun String.codePointLength(): Int = indices.count { it == 0 || !(this[it].isLowSurrogate() && this[it - 1].isHighSurrogate()) }

/** 앞에서 [count] 글자. 글자를 쪼개지 않는다. */
internal fun String.takeCodePoints(count: Int): String = substring(0, codePointEnd(0, count))

/** [size] 글자씩 나눈다. */
internal fun String.chunkedByCodePoints(size: Int): List<String> = buildList {
    var start = 0
    while (start < length) {
        val end = codePointEnd(start, size)
        add(substring(start, end))
        start = end
    }
}

private fun String.codePointEnd(from: Int, count: Int): Int {
    var index = from
    repeat(count) {
        if (index >= length) return length
        index += if (this[index].isHighSurrogate() && index + 1 < length && this[index + 1].isLowSurrogate()) 2 else 1
    }
    return index
}

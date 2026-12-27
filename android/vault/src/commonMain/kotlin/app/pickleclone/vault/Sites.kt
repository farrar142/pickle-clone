package app.pickleclone.vault

/** 호환 분해 뒤 다시 조합한다(NFKC). */
internal expect fun nfkc(text: String): String

/** 넣은 주소나 호스트를 저장하는 사이트로(명세 §5: punycode, 앞의 `www.` 제거). 사이트가 아니면 null. */
fun siteOf(input: String): String? {
    val host = input.trim().substringAfter("://").substringBefore('/').substringBefore('?').substringBefore('#').substringBefore(':')
    val ascii = asciiHost(host) ?: return null
    return storedSite(ascii).takeIf(VaultValues::isHost)
}

private val DOTS = charArrayOf('.', '\u3002', '\uFF0E', '\uFF61')

/** 국제화 도메인을 punycode 로. 비ASCII 라벨에는 글자·결합 부호·숫자·`-` 만 받는다. */
private fun asciiHost(host: String): String? =
    host.split(*DOTS).map { label -> if (label.all { it.code < 0x80 }) label else aceLabel(label) ?: return null }.joinToString(".")

private fun aceLabel(label: String): String? {
    val mapped = nfkc(label.filterNot(::isIgnored).lowercase()).lowercase().replace("ß", "ss").replace('ς', 'σ')
    val points = codePoints(mapped) ?: return null
    if (points.all { it < 0x80 }) return mapped
    if (mapped.startsWith("xn--") || !directionOk(mapped)) return null
    return ("xn--" + punycode(points)).takeIf { it.length <= 63 }
}

/** 있어도 없는 것으로 치는 글자(RFC 3454 B.1). */
private fun isIgnored(c: Char): Boolean = c.code.let {
    it == 0x00AD || it == 0x034F || it == 0x1806 || it in 0x180B..0x180D || it in 0x200B..0x200D || it == 0x2060 || it in 0xFE00..0xFE0F || it == 0xFEFF
}

private val ALLOWED = setOf(
    CharCategory.LOWERCASE_LETTER,
    CharCategory.UPPERCASE_LETTER,
    CharCategory.TITLECASE_LETTER,
    CharCategory.MODIFIER_LETTER,
    CharCategory.OTHER_LETTER,
    CharCategory.NON_SPACING_MARK,
    CharCategory.COMBINING_SPACING_MARK,
    CharCategory.DECIMAL_DIGIT_NUMBER,
)

/** 코드 포인트로 바꾼다. 받지 않는 글자가 있으면 null. BMP 밖은 한자 확장 영역만 받는다. */
private fun codePoints(text: String): List<Int>? {
    val points = mutableListOf<Int>()
    var i = 0
    while (i < text.length) {
        val c = text[i]
        if (c.isHighSurrogate() && i + 1 < text.length && text[i + 1].isLowSurrogate()) {
            val point = 0x10000 + ((c.code - 0xD800) shl 10) + (text[i + 1].code - 0xDC00)
            if (point !in 0x20000..0x3FFFF) return null
            points += point
            i += 2
        } else {
            if (c.code < 0x80) {
                if (!(c in 'a'..'z' || c in '0'..'9' || c == '-')) return null
            } else if (c.category !in ALLOWED) {
                return null
            }
            points += c.code
            i++
        }
    }
    return points
}

private fun isRightToLeft(c: Char): Boolean = c.code.let { it in 0x0590..0x08FF || it in 0xFB1D..0xFDFF || it in 0xFE70..0xFEFC }

/** 오른쪽에서 왼쪽 글자가 든 라벨은 그 글자로 시작하고 끝나며 다른 글자가 섞이지 않는다(RFC 3454 6). */
private fun directionOk(label: String): Boolean =
    label.none(::isRightToLeft) || (isRightToLeft(label.first()) && isRightToLeft(label.last()) && label.none { it.isLetter() && !isRightToLeft(it) })

/** RFC 3492. */
private fun punycode(points: List<Int>): String {
    val out = StringBuilder()
    points.forEach { if (it < 0x80) out.append(it.toChar()) }
    val basic = out.length
    var handled = basic
    if (basic > 0) out.append('-')
    var n = 128
    var delta = 0L
    var bias = 72
    while (handled < points.size) {
        val m = points.filter { it >= n }.min()
        delta += (m - n).toLong() * (handled + 1)
        n = m
        for (point in points) {
            if (point < n) delta++
            if (point != n) continue
            var q = delta
            var k = 36
            while (true) {
                val t = (k - bias).coerceIn(1, 26)
                if (q < t) break
                out.append(digit(t + ((q - t) % (36 - t)).toInt()))
                q = (q - t) / (36 - t)
                k += 36
            }
            out.append(digit(q.toInt()))
            bias = adapt(delta, handled + 1, handled == basic)
            delta = 0
            handled++
        }
        delta++
        n++
    }
    return out.toString()
}

private fun digit(value: Int): Char = if (value < 26) 'a' + value else '0' + (value - 26)

private fun adapt(delta: Long, points: Int, first: Boolean): Int {
    var d = if (first) delta / 700 else delta / 2
    d += d / points
    var k = 0
    while (d > (35 * 26) / 2) {
        d /= 35
        k += 36
    }
    return k + (36 * d / (d + 38)).toInt()
}

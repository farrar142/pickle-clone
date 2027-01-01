package app.pickleclone.designsystem

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text as MaterialText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextDecoration

/** 글 속에서 누른 것. */
sealed interface LinkTarget {
    /** [address] 는 실제로 닿는 주소다. [suspicious] 면 보이는 것과 닿는 곳이 다를 수 있다. */
    data class Web(val url: String, val address: String, val suspicious: Boolean) : LinkTarget
    /** 글 속의 번호와 `sms:`. 문자를 쓴다. */
    data class Phone(val number: String) : LinkTarget
    /** `tel:`. 전화 앱에 번호를 넣어 연다. */
    data class Call(val number: String) : LinkTarget
    data class Mail(val address: String) : LinkTarget
    data class Unsupported(val url: String) : LinkTarget
}

data class FoundLink(val start: Int, val end: Int, val raw: String)

private val FOUND = Regex(
    // 스킴이 있는 주소·www. / 메일 주소 / 전화번호(0·+ 로 시작하거나 15xx 꼴의 전국 번호)
    """(?:\b[a-zA-Z][a-zA-Z0-9+.-]*://|\b(?:mailto|tel|sms):|(?<![\w.@-])www\.)[^\s<>"'「」]+""" +
        """|(?<![\w.+-])[\w.+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+""" +
        """|(?<![\w.+-])(?:(?:\+\d{1,3}[- ]?\d{1,4}|0\d{1,3})[- ]?\d{3,4}[- ]?\d{4}|1[568]\d{2}-\d{4})(?![\w-])""",
)

private const val TRAILING = ".,!?;:…。、"

/** 주소 뒤에 붙은 문장 부호·짝 없는 괄호·조사를 뗀다. */
private fun trimEnd(raw: String): String {
    var s = raw
    while (true) {
        val cut = s.length - s.reversed().takeWhile { it in TRAILING }.length
        s = s.substring(0, cut)
        s = when {
            s.endsWith(")") && s.count { it == ')' } > s.count { it == '(' } -> s.dropLast(1)
            s.endsWith("]") && s.count { it == ']' } > s.count { it == '[' } -> s.dropLast(1)
            else -> break
        }
    }
    val particle = s.takeLastWhile { it.isHangulOrKana() }.length
    if (particle > 0 && particle < s.length && s[s.length - particle - 1].let { it.code < 128 && it.isLetterOrDigit() }) s = s.dropLast(particle)
    return s
}

private fun Char.isHangulOrKana() = this in '가'..'힣' || this in 'ぁ'..'ヿ'

fun findLinks(text: String): List<FoundLink> = FOUND.findAll(text).mapNotNull { m ->
    val raw = trimEnd(m.value)
    if (raw.isEmpty()) null else FoundLink(m.range.first, m.range.first + raw.length, raw)
}.toList()

fun linkTarget(raw: String): LinkTarget {
    val scheme = raw.substringBefore(':', "").lowercase().takeIf { it.isNotEmpty() && it.all { c -> c.isLetterOrDigit() || c in "+.-" } }
    return when {
        scheme == "http" || scheme == "https" -> web(raw)
        raw.startsWith("www.", ignoreCase = true) -> web("https://$raw")
        scheme == "mailto" -> LinkTarget.Mail(raw.substringAfter(':').substringBefore('?'))
        scheme == "tel" -> LinkTarget.Call(raw.substringAfter(':').substringBefore('?').dialable())
        scheme == "sms" -> LinkTarget.Phone(raw.substringAfter(':').substringBefore('?').dialable())
        scheme != null -> LinkTarget.Unsupported(raw)
        '@' in raw -> LinkTarget.Mail(raw)
        else -> LinkTarget.Phone(raw.dialable())
    }
}

private fun String.dialable() = filter { it.isDigit() || it in "+*#" }

private fun web(url: String): LinkTarget.Web {
    val scheme = url.substringBefore("://", "https")
    val afterScheme = url.substringAfter("://", url.substringAfter(':'))
    // 브라우저는 `\` 를 `/` 로 읽는다.
    val slashed = afterScheme.replace('\\', '/')
    val end = slashed.indexOfFirst { it == '/' || it == '?' || it == '#' }.let { if (it < 0) slashed.length else it }
    val authority = slashed.substring(0, end)
    val hostAndPort = authority.substringAfterLast('@')
    val host = if (hostAndPort.startsWith("[")) hostAndPort else hostAndPort.substringBefore(':')
    val port = hostAndPort.removePrefix(host)
    val labels = host.split('.', '。', '．', '｡')
    val lookalike = '%' in host || labels.any { label ->
        label.startsWith("xn--", ignoreCase = true) || label.any { it.code >= 128 && !it.isEastAsian() } ||
            // 라틴 글자에 섞인 `ノ`·`一` 은 `/`·`-` 처럼 보인다.
            (label.any { it.code >= 128 } && label.any { it.code < 128 && it.isLetter() })
    }
    val suspicious = lookalike || '@' in authority || '\\' in afterScheme
    val ascii = labels.joinToString(".") { label -> if (label.all { it.code < 128 }) label else "xn--" + punycode(label.lowercase()) }
    val address = if (suspicious) "$scheme://$ascii$port${slashed.substring(end)}" else url
    return LinkTarget.Web(url, address, suspicious)
}

private fun Char.isEastAsian() = isHangulOrKana() || this in '一'..'鿿' || this == 'ー' || this == '々'

/** RFC 3492. 국제화 도메인의 실제 표기를 만든다. */
internal fun punycode(label: String): String {
    val points = mutableListOf<Int>()
    var i = 0
    while (i < label.length) {
        val c = label[i]
        if (c.isHighSurrogate() && i + 1 < label.length && label[i + 1].isLowSurrogate()) {
            points += 0x10000 + ((c.code - 0xD800) shl 10) + (label[i + 1].code - 0xDC00)
            i += 2
        } else {
            points += c.code
            i++
        }
    }
    val out = StringBuilder()
    for (p in points) if (p < 128) out.append(p.toChar())
    val basic = out.length
    var handled = basic
    if (basic > 0) out.append('-')
    var n = 128
    var delta = 0
    var bias = 72
    fun digit(d: Int) = if (d < 26) 'a' + d else '0' + (d - 26)
    while (handled < points.size) {
        val next = points.filter { it >= n }.min()
        delta += (next - n) * (handled + 1)
        n = next
        for (p in points) {
            if (p < n) delta++
            if (p != n) continue
            var q = delta
            var k = 36
            while (true) {
                val t = (k - bias).coerceIn(1, 26)
                if (q < t) break
                out.append(digit(t + (q - t) % (36 - t)))
                q = (q - t) / (36 - t)
                k += 36
            }
            out.append(digit(q))
            var d = if (handled == basic) delta / 700 else delta / 2
            d += d / (handled + 1)
            var shift = 0
            while (d > 455) {
                d /= 35
                shift += 36
            }
            bias = shift + 36 * d / (d + 38)
            delta = 0
            handled++
        }
        delta++
        n++
    }
    return out.toString()
}

/** 아직 링크가 아닌 주소·번호·메일을 누를 수 있게 한다. */
internal fun linkify(text: AnnotatedString, color: Color, onLink: (LinkTarget) -> Unit): AnnotatedString {
    val found = findLinks(text.text).filterNot { text.hasLinkAnnotations(it.start, it.end) }
    if (found.isEmpty()) return text
    val out = AnnotatedString.Builder(text)
    for (link in found) out.addLink(pressable(link.raw, linkStyle(color), onLink), link.start, link.end)
    return out.toAnnotatedString()
}

internal fun linkStyle(color: Color) = TextLinkStyles(SpanStyle(color = color, textDecoration = TextDecoration.Underline))

internal fun pressable(raw: String, style: TextLinkStyles, onLink: (LinkTarget) -> Unit) = LinkAnnotation.Clickable(raw, style) { onLink(linkTarget(raw)) }

/** 마크다운을 그리지 않는 말풍선. 글은 그대로이고 주소·번호·메일만 누를 수 있다. */
@Composable
fun LinkText(text: String, color: Color, modifier: Modifier = Modifier, style: TextStyle = MaterialTheme.typography.bodyMedium, onLink: (LinkTarget) -> Unit) {
    val press by rememberUpdatedState(onLink)
    val annotated = remember(text, color) { linkify(AnnotatedString(text), color) { press(it) } }
    if (!annotated.hasLinkAnnotations(0, annotated.length)) Text(text, modifier = modifier, style = style, color = color)
    else MaterialText(annotated, modifier = modifier.semantics { contentDescription = text }, style = style, color = color)
}

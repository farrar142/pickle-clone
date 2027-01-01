package app.pickleclone.designsystem

import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle

/** 말풍선에 그리는 마크다운의 색. */
data class MarkdownColors(val code: Color, val codeBackground: Color, val link: Color)

/**
 * 모델 답에 자주 나오는 마크다운만 그린다: `**굵게**`, `*기울임*`, `` `코드` ``, `[링크](https://…)`, `- 목록`/`* 목록`, `# 제목`.
 * 나머지는 글자 그대로 둔다. 링크·주소·번호·메일은 누르면 [onLink] 로 넘기고, 앱이 바로 열지 않는다.
 */
fun markdownToAnnotated(text: String, colors: MarkdownColors, onLink: (LinkTarget) -> Unit = {}): AnnotatedString = linkify(buildAnnotatedString {
    val lines = text.split('\n')
    lines.forEachIndexed { i, raw ->
        val bullet = BULLET.matchEntire(raw)
        val heading = HEADING.matchEntire(raw)
        when {
            bullet != null -> {
                append(bullet.groupValues[1] + "• ")
                inline(bullet.groupValues[2], colors, onLink)
            }
            heading != null -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { inline(heading.groupValues[1], colors, onLink) }
            else -> inline(raw, colors, onLink)
        }
        if (i < lines.lastIndex) append('\n')
    }
}, colors.link, onLink)

private val BULLET = Regex("""^(\s*)[-*]\s+(.*)$""")
private val HEADING = Regex("""^#{1,6}\s+(.*)$""")
private val LINK = Regex("""^\[([^\]\n]+)]\(([a-zA-Z][a-zA-Z0-9+.-]*:(?:[^()\s]|\([^()\s]*\))+)\)""")

private fun AnnotatedString.Builder.inline(s: String, colors: MarkdownColors, onLink: (LinkTarget) -> Unit) {
    var i = 0
    while (i < s.length) {
        val c = s[i]
        val rest = s.substring(i)
        when {
            rest.startsWith("**") && s.indexOf("**", i + 2) > i + 2 -> {
                val end = s.indexOf("**", i + 2)
                withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { inline(s.substring(i + 2, end), colors, onLink) }
                i = end + 2
            }
            c == '`' && s.indexOf('`', i + 1) > i + 1 -> {
                val end = s.indexOf('`', i + 1)
                withStyle(SpanStyle(fontFamily = FontFamily.Monospace, color = colors.code, background = colors.codeBackground)) { append(s.substring(i + 1, end)) }
                i = end + 1
            }
            c == '[' && LINK.find(rest) != null -> {
                val m = LINK.find(rest)!!
                withLink(pressable(m.groupValues[2], linkStyle(colors.link), onLink)) { append(m.groupValues[1]) }
                i += m.value.length
            }
            c == '*' && i + 1 < s.length && !s[i + 1].isWhitespace() && s.indexOf('*', i + 1) > i + 1 && !s[s.indexOf('*', i + 1) - 1].isWhitespace() -> {
                val end = s.indexOf('*', i + 1)
                withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { inline(s.substring(i + 1, end), colors, onLink) }
                i = end + 1
            }
            else -> {
                append(c)
                i++
            }
        }
    }
}

private fun linkNames(text: AnnotatedString, names: List<String>, style: TextLinkStyles, onName: () -> Unit): AnnotatedString {
    if (names.none { text.text.contains(it) }) return text
    val out = AnnotatedString.Builder(text)
    for (name in names) {
        var at = text.text.indexOf(name)
        while (at >= 0) {
            val end = at + name.length
            if (!text.hasLinkAnnotations(at, end)) out.addLink(LinkAnnotation.Clickable(name, style) { onName() }, at, end)
            at = text.text.indexOf(name, end)
        }
    }
    return out.toAnnotatedString()
}

@Composable
fun MarkdownText(
    text: String,
    color: Color,
    modifier: Modifier = Modifier,
    style: TextStyle = MaterialTheme.typography.bodyMedium,
    /** 글 속에서 누를 수 있게 하는 이름. */
    names: List<String> = emptyList(),
    onName: () -> Unit = {},
    onLink: (LinkTarget) -> Unit = {},
) {
    val scheme = MaterialTheme.colorScheme
    val open by rememberUpdatedState(onName)
    val press by rememberUpdatedState(onLink)
    val annotated = remember(text, scheme, names) {
        val plain = markdownToAnnotated(text, MarkdownColors(code = scheme.onSurface, codeBackground = scheme.surfaceVariant, link = scheme.primary)) { press(it) }
        linkNames(plain, names, TextLinkStyles(SpanStyle(color = scheme.primary, textDecoration = TextDecoration.Underline))) { open() }
    }
    // 기호를 뗀 평문을 접근성 설명으로도 준다: 서식·링크 조각이 섞인 글도 TalkBack·UI 덤프가 통째로 읽는다(F3).
    Text(annotated, modifier = modifier.semantics { contentDescription = annotated.text }, style = style, color = color)
}

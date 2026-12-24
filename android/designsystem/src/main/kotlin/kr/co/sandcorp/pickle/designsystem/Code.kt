package kr.co.sandcorp.pickle.designsystem

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text as MaterialText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextDirection
import kotlinx.coroutines.flow.first

/** [text] 는 화면에 그릴 글, [marks] 는 그 가운데 원문에 없는 표시의 자리. */
data class Revealed(val text: String, val marks: List<IntRange>)

private const val LRM = '‎'

// 글자 종류로는 안 잡히지만 화면에서는 비어 보이는 것: 결합 연결자, 한글 채움 글자, 점 없는 점자, 크메르 모음 자리, 변형 선택자.
private val BLANK = intArrayOf(0x034F, 0x115F, 0x1160, 0x17B4, 0x17B5, 0x2800, 0x3164, 0xFFA0)

private fun hidden(cp: Int): Boolean = when (Character.getType(cp).toByte()) {
    Character.CONTROL, Character.FORMAT, Character.LINE_SEPARATOR, Character.PARAGRAPH_SEPARATOR,
    Character.PRIVATE_USE, Character.UNASSIGNED, Character.SURROGATE,
    -> true
    Character.SPACE_SEPARATOR -> cp != ' '.code
    else -> cp in BLANK || cp in 0x180B..0x180F || cp in 0xFE00..0xFE0F || cp in 0xE0000..0xE0FFF
}

private fun rightToLeft(cp: Int): Boolean = Character.getDirectionality(cp).let {
    it == Character.DIRECTIONALITY_RIGHT_TO_LEFT || it == Character.DIRECTIONALITY_RIGHT_TO_LEFT_ARABIC || it == Character.DIRECTIONALITY_ARABIC_NUMBER
}

/**
 * 사람이 읽고 허락하는 원문: 줄바꿈·탭·보이지 않는 글자·글 방향을 바꾸는 글자를 눈에 보이게 바꾼다.
 * 오른쪽에서 왼쪽으로 쓰는 글자는 하나씩 LRM 으로 감싸 적힌 순서 그대로 놓는다.
 */
fun revealText(source: String): Revealed {
    val out = StringBuilder(source.length)
    val marks = mutableListOf<IntRange>()
    fun mark(s: String) {
        marks += out.length until out.length + s.length
        out.append(s)
    }
    var i = 0
    while (i < source.length) {
        val cp = source.codePointAt(i)
        i += Character.charCount(cp)
        when {
            cp == '\n'.code -> {
                mark("↵")
                out.append('\n')
            }
            cp == '\t'.code -> mark("⇥")
            hidden(cp) -> mark("[U+%04X]".format(cp))
            rightToLeft(cp) -> out.append(LRM).appendCodePoint(cp).append(LRM)
            else -> out.appendCodePoint(cp)
        }
    }
    return Revealed(out.toString(), marks)
}

private const val ZWSP = '\u200B'

/** 경로가 구분자에서 줄을 바꾸게 보이는 글에만 자리를 넣는다(`dir /s` 처럼 앞이 빈 칸이면 두지 않는다). */
fun breakAtSeparators(source: Revealed): Revealed {
    val text = source.text
    val cuts = text.indices.filter { i ->
        i > 0 && (text[i] == '\\' || text[i] == '/') && !text[i - 1].isWhitespace() && i + 1 < text.length && text[i + 1] != '\\' && text[i + 1] != '/'
    }.map { it + 1 }
    if (cuts.isEmpty()) return source
    val out = StringBuilder(text)
    for (at in cuts.asReversed()) out.insert(at, ZWSP)
    fun moved(i: Int) = i + cuts.count { it <= i }
    return Revealed(out.toString(), source.marks.map { moved(it.first)..moved(it.last) })
}

/**
 * 고정폭 원문 상자. 가로로 밀지 않고 줄을 바꾸며, 길면 상자 안에서 위아래로 민다.
 * 글 끝이 한 번 보이면(처음부터 다 보이는 것 포함) [onSeenEnd] 를 부른다.
 */
@Composable
fun CodeBlock(text: String, modifier: Modifier = Modifier, onSeenEnd: () -> Unit = {}) {
    key(text) {
        val scroll = rememberScrollState()
        val seen by rememberUpdatedState(onSeenEnd)
        LaunchedEffect(scroll) {
            // 배치되기 전의 maxValue 는 Int.MAX_VALUE 다.
            snapshotFlow { scroll.maxValue != Int.MAX_VALUE && scroll.value >= scroll.maxValue }.first { it }
            seen()
        }
        val shown = remember { revealText(text) }
        val mark = SpanStyle(color = PickleTheme.colors.onAskBand, background = PickleTheme.colors.askBand)
        val laid = remember { breakAtSeparators(shown) }
        val annotated = buildAnnotatedString {
            append(laid.text)
            laid.marks.forEach { addStyle(mark, it.first, it.last + 1) }
        }
        Box(
            modifier
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.surfaceVariant, PickleTheme.shapes.button)
                .heightIn(max = PickleTheme.sizes.codeBlockMax)
                .verticalScroll(scroll)
                .padding(PickleTheme.spacing.sm),
        ) {
            MaterialText(
                annotated,
                Modifier.clearAndSetSemantics { this.text = AnnotatedString(shown.text) },
                color = MaterialTheme.colorScheme.onSurface,
                style = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace, textDirection = TextDirection.Ltr),
            )
        }
    }
}

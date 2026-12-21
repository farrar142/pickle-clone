package kr.co.sandcorp.pickle.designsystem

import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text as MaterialText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow

private const val WORD_JOINER = '⁠'

/**
 * 어절 안에서는 줄을 바꾸지 않는다(CSS 의 `word-break: keep-all`).
 * 안드로이드는 한글을 음절마다 끊을 수 있어(`LineBreak.Heading` 의 구절 끊기는 일본어 로캘용이라 한국어에는 듣지 않는다)
 * 어절 가운데서 줄이 바뀐다 — 어절의 글자 사이에 WORD JOINER 를 끼워 막는다. 공백·줄바꿈·문장부호 자리에서만 끊긴다.
 * 글자 사이에 낀 보이지 않는 글자는 접근성·시험이 읽는 글(semantics)에는 넣지 않는다.
 * 어절이 한 줄보다 길면 그래도 글자 사이에서 끊긴다(넘치지 않는다).
 */
fun String.keepWords(): String {
    if (length < 2) return this
    val out = StringBuilder(length * 2)
    for (i in indices) {
        val c = this[i]
        out.append(c)
        val n = getOrNull(i + 1) ?: break
        // 글자·숫자 사이에만 끼운다 — 이모지·변형 선택자·문장부호 사이는 건드리지 않는다.
        if (c.isLetterOrDigit() && n.isLetterOrDigit()) out.append(WORD_JOINER)
    }
    return out.toString()
}

/** material3 `Text` 와 같되 어절 단위로 줄을 바꾼다([keepWords]). 화면 코드는 이 `Text` 를 쓴다. */
@Composable
fun Text(
    text: String,
    modifier: Modifier = Modifier,
    color: Color = Color.Unspecified,
    textAlign: TextAlign? = null,
    overflow: TextOverflow = TextOverflow.Clip,
    softWrap: Boolean = true,
    maxLines: Int = Int.MAX_VALUE,
    minLines: Int = 1,
    onTextLayout: ((TextLayoutResult) -> Unit)? = null,
    style: TextStyle = LocalTextStyle.current,
) {
    MaterialText(
        text.keepWords(),
        modifier = modifier.clearAndSetSemantics { this.text = AnnotatedString(text) },
        color = color.takeIf { it != Color.Unspecified } ?: LocalContentColor.current,
        textAlign = textAlign,
        overflow = overflow,
        softWrap = softWrap,
        maxLines = maxLines,
        minLines = minLines,
        onTextLayout = onTextLayout,
        style = style,
    )
}

package app.pickleclone.designsystem

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow

private const val LARGE_FONT_SCALE = 1.5f
private const val LONG_NAME_CHARS = 60
private const val NAME_TAIL_CHARS = 16

/** 글씨를 크게 키운 화면. 좌우로 나란한 것을 위아래로 놓고, 한 줄로 자르던 것을 여러 줄로 보인다. */
@Composable
fun isLargeText(): Boolean = effectiveFontScale() >= LARGE_FONT_SCALE

/** 본문 글자에 실제로 곱해지는 배율: 휴대폰 글자 크기 × 앱의 글씨 크기. */
@Composable
fun effectiveFontScale(): Float = LocalDensity.current.fontScale * PickleTheme.display.text.factor

/** 아주 긴 이름은 가운데를 줄인다. 끝(확장자)은 남는다. */
internal fun String.shortenMiddle(): String {
    if (length <= LONG_NAME_CHARS) return this
    var head = LONG_NAME_CHARS - NAME_TAIL_CHARS - 1
    var tail = length - NAME_TAIL_CHARS
    // 이모지(서로게이트 쌍)는 가르지 않는다.
    if (this[head - 1].isHighSurrogate()) head--
    if (this[tail].isLowSurrogate()) tail++
    return substring(0, head) + "…" + substring(tail)
}

/** 파일 이름. 확장자까지 읽힌다: 보통 글씨는 한 줄에 가운데를 줄이고, 큰 글씨는 줄을 늘린다. */
@Composable
fun FileName(name: String, style: TextStyle, modifier: Modifier = Modifier) {
    if (isLargeText()) {
        Text(name.shortenMiddle(), modifier = modifier, style = style)
    } else {
        Text(name, modifier = modifier, style = style, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
    }
}

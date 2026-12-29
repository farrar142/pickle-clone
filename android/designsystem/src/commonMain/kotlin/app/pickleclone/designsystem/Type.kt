package app.pickleclone.designsystem

import androidx.compose.material3.Typography
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import app.pickleclone.designsystem.resources.Res
import app.pickleclone.designsystem.resources.pretendard_variable
import org.jetbrains.compose.resources.Font

// Pretendard(SIL OFL 1.1, composeResources/files/licenses/Pretendard-OFL.txt) 가변 글꼴 한 파일. 한글 자간 0.
@Composable
internal fun pretendard(): FontFamily = FontFamily(
    listOf(400, 500, 600, 700, 800).map {
        Font(Res.font.pretendard_variable, FontWeight(it), variationSettings = FontVariation.Settings(FontVariation.weight(it)))
    },
)

// 제목은 어절 단위로 줄을 바꾼다(「알려 주세」/「요」처럼 낱말 가운데서 끊지 않게).
private class Styles(private val family: FontFamily, private val scale: Float) {
    fun style(size: Int, line: Int, weight: Int, lineBreak: LineBreak = LineBreak.Unspecified) = TextStyle(
        fontFamily = family,
        fontWeight = FontWeight(weight),
        fontSize = (size * scale).sp,
        lineHeight = (line * scale).sp,
        letterSpacing = 0.em,
        lineBreak = lineBreak,
    )
}

internal fun pickleTypography(family: FontFamily, scale: Float = 1f) = with(Styles(family, scale)) { Typography(
    displaySmall = style(28, 36, 800, LineBreak.Heading),
    headlineMedium = style(28, 36, 800, LineBreak.Heading),
    headlineSmall = style(22, 30, 700, LineBreak.Heading),
    titleLarge = style(22, 30, 700, LineBreak.Heading),
    titleMedium = style(17, 24, 600),
    titleSmall = style(15, 20, 600),
    bodyLarge = style(17, 26, 400),
    bodyMedium = style(15, 22, 400),
    bodySmall = style(13, 18, 400),
    labelLarge = style(15, 20, 600),
    labelMedium = style(13, 16, 600),
    labelSmall = style(11, 14, 500),
) }

/** Material 단계에 없는 글자. `PickleTheme.type.amount` 처럼 읽는다. */
@Immutable
data class PickleType(
    /** 결제 금액. */
    val amount: TextStyle,
    /** 답해야 하는 카드와 확인 창의 제목. */
    val emphasis: TextStyle,
    /** 고른 탭의 이름. */
    val tabSelected: TextStyle,
    /** 직접 하기 아래 줄에서 고른 도구. */
    val toolSelected: TextStyle,
)

internal fun pickleType(family: FontFamily, scale: Float = 1f) = with(Styles(family, scale)) { PickleType(
    amount = style(28, 36, 700),
    emphasis = style(20, 28, 700, LineBreak.Heading),
    tabSelected = style(11, 14, 700),
    toolSelected = style(15, 20, 800),
) }

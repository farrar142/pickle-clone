package kr.co.sandcorp.pickle.designsystem

import androidx.compose.material3.Typography
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp

// 기기 기본 산세리프(한글은 기기 글꼴)를 쓴다. 한글은 자간 0.
// 제목은 어절 단위로 줄을 바꾼다(「알려 주세」/「요」처럼 낱말 가운데서 끊지 않게).
private fun style(size: Int, line: Int, weight: FontWeight, lineBreak: LineBreak = LineBreak.Unspecified) = TextStyle(
    fontFamily = FontFamily.SansSerif,
    fontWeight = weight,
    fontSize = size.sp,
    lineHeight = line.sp,
    letterSpacing = 0.em,
    lineBreak = lineBreak,
)

internal val PickleTypography = Typography(
    displaySmall = style(32, 40, FontWeight.Bold, LineBreak.Heading),
    headlineMedium = style(28, 36, FontWeight.Bold, LineBreak.Heading),
    headlineSmall = style(24, 32, FontWeight.Bold, LineBreak.Heading),
    titleLarge = style(20, 28, FontWeight.SemiBold, LineBreak.Heading),
    titleMedium = style(17, 24, FontWeight.SemiBold),
    titleSmall = style(15, 20, FontWeight.SemiBold),
    bodyLarge = style(17, 26, FontWeight.Normal),
    bodyMedium = style(15, 22, FontWeight.Normal),
    bodySmall = style(13, 18, FontWeight.Normal),
    labelLarge = style(15, 20, FontWeight.Medium),
    labelMedium = style(13, 16, FontWeight.Medium),
    labelSmall = style(11, 14, FontWeight.Medium),
)

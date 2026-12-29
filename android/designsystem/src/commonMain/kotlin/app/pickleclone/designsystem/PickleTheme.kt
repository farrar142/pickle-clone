package app.pickleclone.designsystem

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf

private val LocalDisplayStyle = staticCompositionLocalOf { DisplayStyle() }
private val LocalDark = staticCompositionLocalOf { false }
private val LocalSemantic = staticCompositionLocalOf { LightSemantic }
private val LocalSpacing = staticCompositionLocalOf { PickleSpacing() }
private val LocalSizes = staticCompositionLocalOf { PickleSizes() }
private val LocalElevation = staticCompositionLocalOf { PickleElevation() }
private val LocalAlpha = staticCompositionLocalOf { PickleAlpha() }
private val LocalShapes = staticCompositionLocalOf { PickleShapes() }
private val LocalType = staticCompositionLocalOf<PickleType> { error("PickleTheme 밖이다") }

/**
 * 앱 전체 테마. 색은 기기 배경화면 색(dynamic color)을 따르지 않고 피클 클론 고유 색을 쓴다.
 * 화면 코드는 색·글꼴·모양을 [MaterialTheme] 와 [PickleTheme] 객체에서만 읽는다.
 */
@Composable
fun PickleTheme(darkTheme: Boolean = isSystemInDarkTheme(), display: DisplayStyle = DisplayStyle(), content: @Composable () -> Unit) {
    val family = pretendard()
    CompositionLocalProvider(
        LocalSemantic provides remember(darkTheme, display.bubble) { (if (darkTheme) DarkSemantic else LightSemantic).withBubble(display.bubble, darkTheme) },
        LocalDisplayStyle provides display,
        LocalDark provides darkTheme,
        LocalSpacing provides PickleSpacing(),
        LocalSizes provides PickleSizes(),
        LocalElevation provides PickleElevation(),
        LocalShapes provides PickleShapes(),
        LocalAlpha provides PickleAlpha(),
        LocalType provides remember(family, display.text) { pickleType(family, display.text.factor) },
    ) {
        val colors = if (darkTheme) DarkColors else LightColors
        MaterialTheme(
            colorScheme = colors,
            typography = remember(family, display.text) { pickleTypography(family, display.text.factor) },
            shapes = PickleMaterialShapes,
        ) {
            // 색을 주지 않은 Text·Icon 의 기본색. 없으면 Material 기본(검정)이라 다크 모드에서 묻힌다(리뷰 F6).
            CompositionLocalProvider(LocalContentColor provides colors.onBackground, content = content)
        }
    }
}

/** Material 역할 밖의 토큰. `PickleTheme.spacing.lg` 처럼 읽는다. */
object PickleTheme {
    /** 사용자가 고른 화면 모양. */
    val display: DisplayStyle
        @Composable @ReadOnlyComposable get() = LocalDisplayStyle.current
    val dark: Boolean
        @Composable @ReadOnlyComposable get() = LocalDark.current
    val colors: PickleSemanticColors
        @Composable @ReadOnlyComposable get() = LocalSemantic.current
    val spacing: PickleSpacing
        @Composable @ReadOnlyComposable get() = LocalSpacing.current
    val sizes: PickleSizes
        @Composable @ReadOnlyComposable get() = LocalSizes.current
    val elevation: PickleElevation
        @Composable @ReadOnlyComposable get() = LocalElevation.current
    val alpha: PickleAlpha
        @Composable @ReadOnlyComposable get() = LocalAlpha.current
    val shapes: PickleShapes
        @Composable @ReadOnlyComposable get() = LocalShapes.current
    val type: PickleType
        @Composable @ReadOnlyComposable get() = LocalType.current
}

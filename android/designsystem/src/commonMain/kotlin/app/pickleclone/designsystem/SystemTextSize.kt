package app.pickleclone.designsystem

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density

/** 앱이 떠 있는 동안 따라가는 시스템 글자 배율. null 이면 Compose 가 준 값을 그대로 쓴다(안드로이드). */
internal val LocalSystemFontScale = compositionLocalOf<Float?> { null }

/** 창·시트·메뉴·툴팁은 Compose 가 글자 배율을 새로 넣으므로 그 안에도 둔다. */
@Composable
fun SystemTextSize(content: @Composable () -> Unit) {
    val density = LocalDensity.current
    val scale = LocalSystemFontScale.current
    CompositionLocalProvider(LocalDensity provides if (scale == null) density else Density(density.density, scale), content = content)
}

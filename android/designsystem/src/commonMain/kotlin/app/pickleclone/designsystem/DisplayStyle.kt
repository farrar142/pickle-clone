package app.pickleclone.designsystem

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color

/** 내 말풍선 색. [Default] 는 테마의 초록이다. */
enum class BubbleColor { Default, Black, Cream, Lavender, Teal, Pink }

/** 프로필 사진 크기. [Normal] 에 [scale] 을 곱한다. */
enum class PhotoSize(val scale: Float) { Hidden(0f), Small(0.75f), Normal(1f), Large(1.25f), XLarge(1.5f) }

/** 글씨 크기. 휴대폰 글자 크기에 [factor] 를 곱한다. */
enum class TextSize(val factor: Float) { Small(0.85f), Normal(1f), Large(1.15f) }

/** 사용자가 고른 화면 모양. */
@Immutable
data class DisplayStyle(val bubble: BubbleColor = BubbleColor.Default, val photo: PhotoSize = PhotoSize.Normal, val text: TextSize = TextSize.Normal)

/** 프로필 사진의 테스트 태그. */
const val PROFILE_PHOTO_TAG = "profile-photo"

/** [color] 를 입힌 색. 값의 원본은 docs/design/system.md 의 말풍선 색 표다. */
internal fun PickleSemanticColors.withBubble(color: BubbleColor, dark: Boolean): PickleSemanticColors {
    val (back, fore) = when (color) {
        BubbleColor.Default -> return this
        BubbleColor.Black -> if (dark) Color(0xFF3A3D37) to Color(0xFFFFFFFF) else Color(0xFF1B1C19) to Color(0xFFFFFFFF)
        BubbleColor.Cream -> if (dark) Color(0xFF4A4022) to Color(0xFFF6E7B8) else Color(0xFFFBEBC0) to Color(0xFF3A2E0A)
        BubbleColor.Lavender -> if (dark) Color(0xFF43385E) to Color(0xFFEADFFF) else Color(0xFFE6DDF7) to Color(0xFF2A1F4A)
        BubbleColor.Teal -> if (dark) Color(0xFF004F52) to Color(0xFFB8F1F2) else Color(0xFF00696D) to Color(0xFFFFFFFF)
        BubbleColor.Pink -> if (dark) Color(0xFF5E2C3D) to Color(0xFFFFD9E2) else Color(0xFFFADAE3) to Color(0xFF4A1426)
    }
    return copy(bubbleMine = back, onBubbleMine = fore)
}

/** 말풍선 색 하나를 보이는 작은 원. 지금 밝기의 색이다. */
@Composable
fun BubbleSwatch(color: BubbleColor, dark: Boolean, modifier: Modifier = Modifier) {
    val base = if (dark) DarkSemantic else LightSemantic
    Box(modifier.size(PickleTheme.sizes.icon).background(base.withBubble(color, dark).bubbleMine, PickleTheme.shapes.pill))
}

package app.pickleclone.designsystem

import androidx.compose.material3.ColorScheme
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import kotlin.test.assertEquals
import kotlin.test.Test

/** 본문 글자 짝의 WCAG 대비가 4.5 이상이다. 새 글자색을 더하면 여기에 짝을 더한다. */
class ContrastTest {
    private fun ratio(a: Color, b: Color): Float {
        val (hi, lo) = listOf(a.luminance(), b.luminance()).sortedDescending()
        return (hi + 0.05f) / (lo + 0.05f)
    }

    @Test
    fun 모습의_색은_바탕이나_눈동자와_3_이상이다() {
        val low = LookPalette.flatMap { (name, color) ->
            listOf("light" to if (name in PastelLookColors) LookDark else LightColors.background, "dark" to DarkColors.background)
                .filter { ratio(color, it.second) < 3f }.map { "$name/${it.first}" }
        }
        assertEquals(emptyList(), low)
    }

    private fun low(theme: String, c: ColorScheme, t: PickleSemanticColors): List<String> {
        val pairs = buildList {
            for ((bgName, bg) in listOf("background" to c.background, "surfaceRaised" to t.surfaceRaised, "quiet" to c.surfaceContainer)) {
                add("onSurface/$bgName" to (c.onSurface to bg))
                add("onSurfaceVariant/$bgName" to (c.onSurfaceVariant to bg))
                add("textOff/$bgName" to (t.textOff to bg))
                add("primary/$bgName" to (c.primary to bg))
                add("error/$bgName" to (c.error to bg))
            }
            add("success/background" to (t.success to c.background))
            add("onPrimary/primary" to (c.onPrimary to c.primary))
            add("onPrimaryContainer" to (c.onPrimaryContainer to c.primaryContainer))
            add("onTonal/tonal" to (t.onTonal to t.tonal))
            add("onAskBand/askBand" to (t.onAskBand to t.askBand))
            add("onErrorContainer" to (c.onErrorContainer to c.errorContainer))
            add("onDangerFill" to (t.onDangerFill to t.dangerFill))
            add("onBubbleMine" to (t.onBubbleMine to t.bubbleMine))
            add("onBubbleAgent" to (t.onBubbleAgent to t.bubbleAgent))
        }
        return pairs.filter { (_, p) -> ratio(p.first, p.second) < 4.5f }.map { (name, p) -> "$theme $name ${ratio(p.first, p.second)}" }
    }

    @Test
    fun 글자_대비는_4_5_이상() {
        val found = BubbleColor.entries.flatMap {
            low("light $it", LightColors, LightSemantic.withBubble(it, false)) + low("dark $it", DarkColors, DarkSemantic.withBubble(it, true))
        }
        assertEquals(emptyList<String>(), found)
    }
}

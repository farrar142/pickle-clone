package kr.co.sandcorp.pickle.interpreter

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.Density
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** 카드의 이름·값 줄: 보통 글씨는 나란히, 큰 글씨는 위아래. */
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w320dp-h640dp")
class CardRowLayoutTest {
    @get:Rule
    val rule = createComposeRule()

    private val row = parseBundle(
        """{"schema":1,"name":"t","version":1,"root":{"type":"Row","children":[
        {"type":"Text","text":"가게","style":"caption"},{"type":"Text","text":"가람마트 성수점 (shop.example) 서울 성동구 아차산로 가람빌딩 일 층"}]}}""",
    )!!

    private fun show(fontScale: Float) {
        rule.setContent {
            val density = LocalDensity.current.density
            CompositionLocalProvider(LocalDensity provides Density(density, fontScale)) {
                PickleTheme { BundleView(row, Value.Obj(emptyMap()), "2026-12-21T04:00:00Z", {}, frame = BundleFrame(ask = true)) }
            }
        }
    }

    private fun label() = rule.onNodeWithText("가게").getUnclippedBoundsInRoot()

    private fun value() = rule.onNodeWithText("가람마트", substring = true).getUnclippedBoundsInRoot()

    @Test
    fun 보통_글씨에서는_이름이_값의_첫_줄에_선다() {
        show(1f)
        assertTrue(label().right <= value().left)
        // 첫 줄 안에 있다: 여러 줄 값의 가운데로 내려가지 않는다.
        assertTrue(label().top < value().top + (label().bottom - label().top))
        assertTrue(label().bottom < value().bottom)
    }

    @Test
    fun 큰_글씨에서는_이름_아래에_값이_온다() {
        show(2f)
        assertTrue(label().bottom <= value().top)
        assertEquals(label().left, value().left)
    }
}

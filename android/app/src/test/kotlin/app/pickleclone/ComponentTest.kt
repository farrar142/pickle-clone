package app.pickleclone

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import app.pickleclone.designsystem.*
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import app.pickleclone.designsystem.PickleIcons

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "+w320dp-h640dp-xhdpi")
class ComponentTest {
    @get:Rule
    val rule = createComposeRule()

    @Test
    fun 글씨_2배_폭_320dp_에서_결정_버튼은_세로로_붙고_주_버튼이_위다() {
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = 2f)) {
                PickleTheme { DecisionButtons("주문하기", {}, "주문하지 않기", {}, Modifier.width(256.dp)) }
            }
        }
        val yes = rule.onNodeWithText("주문하기").assertIsDisplayed().getUnclippedBoundsInRoot()
        val no = rule.onNodeWithText("주문하지 않기").assertIsDisplayed().getUnclippedBoundsInRoot()
        assertTrue(yes.bottom <= no.top)
        assertTrue("사이가 벌어지지 않는다", no.top - yes.bottom <= 16.dp)
    }

    @Test
    fun 누르는_자리는_48dp_이상() {
        rule.setContent {
            PickleTheme {
                Column {
                    PickleButton("글자", {}, kind = ButtonKind.Text)
                    ListRow("줄", onClick = {})
                    SwitchRow("알림", true, {})
                    TopTabs(listOf("갈래"), 0, {})
                    CallControls(listOf(CallToggle("스피커", PickleIcons.Speaker, false, {})), "끊기", PickleIcons.CallEnd, {})
                }
            }
        }
        for (label in listOf("글자", "줄", "알림", "갈래", "스피커", "끊기")) rule.onNodeWithText(label).assertHeightIsAtLeast(48.dp)
    }

    @Test
    fun 글씨를_크게_키워도_통화_단추의_상태_글이_보인다() {
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = 2f)) {
                PickleTheme { CallControls(listOf(CallToggle("음소거", PickleIcons.Mic, true, {}, "켜짐 · 내 말이 안 들려요")), "끊기", PickleIcons.CallEnd, {}) }
            }
        }
        rule.onNodeWithText("켜짐 · 내 말이 안 들려요", useUnmergedTree = true).assertIsDisplayed()
    }
}

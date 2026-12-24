package kr.co.sandcorp.pickle

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.WindowInsets
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import androidx.core.graphics.Insets
import androidx.core.view.WindowInsetsCompat
import kr.co.sandcorp.pickle.designsystem.OverlayScreen
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class OverlayScreenTest {
    @get:Rule
    val rule = createComposeRule()

    @Test
    fun 덮는_화면의_아래_내용은_탐색_막대_위에_놓인다() {
        val bars = WindowInsetsCompat.Builder()
            .setInsets(WindowInsetsCompat.Type.statusBars(), Insets.of(0, 30, 0, 0))
            .setInsets(WindowInsetsCompat.Type.navigationBars(), Insets.of(0, 0, 0, 40))
            .build()
        rule.setContent {
            DeviceConfigurationOverride(DeviceConfigurationOverride.WindowInsets(bars)) {
                PickleTheme {
                    Box(Modifier.fillMaxSize().testTag("screen")) {
                        OverlayScreen {
                            Box(Modifier.fillMaxSize(), Alignment.BottomCenter) { Box(Modifier.width(10.dp).height(10.dp).testTag("bottom")) }
                        }
                    }
                }
            }
        }
        val root = rule.onNodeWithTag("screen").fetchSemanticsNode().boundsInRoot
        val bottom = rule.onNodeWithTag("bottom").fetchSemanticsNode().boundsInRoot
        assertEquals(40f, root.bottom - bottom.bottom, 1f)
    }
}

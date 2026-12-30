package app.pickleclone

import android.view.View
import android.view.ViewGroup
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.activity.ComponentActivity
import app.pickleclone.ui.SideSafeArea
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "+w800dp-h360dp-land")
class SideSafeAreaTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun `옆에 온 카메라 구멍과 내비게이션 막대만큼 내용을 들인다`() {
        compose.setContent { SideSafeArea { Box(Modifier.fillMaxSize().testTag("content")) } }
        val insets = WindowInsetsCompat.Builder()
            .setInsets(WindowInsetsCompat.Type.displayCutout(), Insets.of(40, 0, 0, 0))
            .setInsets(WindowInsetsCompat.Type.navigationBars(), Insets.of(0, 0, 24, 0))
            .build()
        compose.runOnUiThread { ViewCompat.dispatchApplyWindowInsets(composeView(), insets) }

        val screen = compose.runOnUiThread { composeView().width }
        val bounds = compose.onNodeWithTag("content").fetchSemanticsNode().boundsInRoot
        assertEquals(40f, bounds.left)
        assertEquals(screen - 24f, bounds.right)
    }

    private fun composeView(): View = (compose.activity.findViewById<ViewGroup>(android.R.id.content).getChildAt(0) as ViewGroup).getChildAt(0)
}

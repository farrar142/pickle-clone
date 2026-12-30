package app.pickleclone.designsystem

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.runComposeUiTest
import kotlin.test.Test
import kotlin.test.assertEquals
import platform.Foundation.NSNotificationCenter
import platform.UIKit.UIContentSizeCategoryAccessibilityExtraExtraExtraLarge
import platform.UIKit.UIContentSizeCategoryDidChangeNotification
import platform.UIKit.UIContentSizeCategoryLarge

@OptIn(ExperimentalTestApi::class)
class FollowSystemTextSizeTest {
    /** 떠 있는 화면과 창이 바뀐 글자 크기를 받고, 화면이 기억한 것은 남는다. */
    @Test
    fun textSizeChangeReachesScreenAndDialogKeepingState() = runComposeUiTest {
        var category = UIContentSizeCategoryLarge
        var screen = 0f
        var dialog = 0f
        var made = 0
        var open by mutableStateOf(false)
        setContent {
            FollowSystemTextSize({ category }) {
                remember { made++ }
                screen = LocalDensity.current.fontScale
                if (open) PickleDialog({}) { dialog = LocalDensity.current.fontScale }
            }
        }
        waitForIdle()
        assertEquals(1f, screen)
        open = true
        waitForIdle()

        category = UIContentSizeCategoryAccessibilityExtraExtraExtraLarge
        runOnUiThread { NSNotificationCenter.defaultCenter.postNotificationName(UIContentSizeCategoryDidChangeNotification, null) }
        waitForIdle()

        assertEquals(1.8f, screen)
        assertEquals(1.8f, dialog)
        assertEquals(1, made)
    }
}

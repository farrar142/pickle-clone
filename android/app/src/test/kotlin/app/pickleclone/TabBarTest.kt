package app.pickleclone

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertHeightIsEqualTo
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.ConnectionState
import app.pickleclone.ui.ChatHomeScreen
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "+w360dp-h740dp-xhdpi")
class TabBarTest {
    @get:Rule
    val rule = createComposeRule()

    @Test
    fun 글씨_크기_2배에서도_아래_탭은_그림만_터치_영역_높이다() {
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = 2f)) {
                PickleTheme { ChatHomeScreen("삐뺘", ChatState(connection = ConnectionState.Online, loaded = true), {}, { _, _ -> }, {}) }
            }
        }
        rule.onNodeWithText("나의 피클").assertDoesNotExist()
        rule.onNodeWithContentDescription("나의 피클").assertHeightIsEqualTo(48.dp)
    }
}

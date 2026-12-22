package kr.co.sandcorp.pickle

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertHeightIsEqualTo
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.protocol.ChatState
import kr.co.sandcorp.pickle.protocol.ConnectionState
import kr.co.sandcorp.pickle.ui.ChatHomeScreen
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h740dp-xhdpi")
class TabBarTest {
    @get:Rule
    val rule = createComposeRule()

    @Test
    fun 글씨_크기_2배에서도_탭_이름은_한_줄에_다_보인다() {
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = 2f)) {
                PickleTheme { ChatHomeScreen("삐뺘", ChatState(connection = ConnectionState.Online, loaded = true), {}, { _, _ -> }, {}) }
            }
        }
        // 한 줄이면 아이콘과 이름이 터치 영역 높이 안에 들어간다. 두 줄로 넘어가면 더 커지고 막대에 잘린다.
        rule.onNodeWithText("나의 피클").assertHeightIsEqualTo(48.dp)
    }
}

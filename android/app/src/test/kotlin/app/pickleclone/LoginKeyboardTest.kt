package app.pickleclone

import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.ui.EmailLoginScreen
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class LoginKeyboardTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun 자판이_뜨면_로그인_단추만_남겨_입력_칸을_가리지_않는다() {
        compose.setContent { PickleTheme { EmailLoginScreen(null, false, emptyList(), { _, _ -> }, {}, {}, {}, {}) } }
        compose.onNodeWithText("이메일로 가입").assertIsDisplayed()

        val ime = WindowInsetsCompat.Builder().setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, 300)).build()
        compose.runOnUiThread { ViewCompat.dispatchApplyWindowInsets(composeView(), ime) }

        compose.onNodeWithText("이메일로 가입").assertDoesNotExist()
        compose.onAllNodesWithText("로그인").assertCountEquals(2)
    }

    private fun composeView(): View = (compose.activity.findViewById<ViewGroup>(android.R.id.content).getChildAt(0) as ViewGroup).getChildAt(0)
}

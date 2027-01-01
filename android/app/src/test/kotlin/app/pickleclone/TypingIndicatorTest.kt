package app.pickleclone

import android.content.Context
import android.provider.Settings
import androidx.compose.runtime.CompositionLocalProvider
import androidx.test.core.app.ApplicationProvider
import androidx.compose.ui.test.onNodeWithTag
import app.pickleclone.ui.LocalReduceMotion
import app.pickleclone.ui.TYPING_MOVING_TAG
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.ConnectionState
import app.pickleclone.ui.ChatHomeScreen
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TypingIndicatorTest {
    @get:Rule
    val rule = createComposeRule()

    private fun item(role: String, failed: Boolean = false) =
        ChatItem("m:$role", role, null, role, "text", JsonObject(mapOf("text" to JsonPrimitive("안녕"))), null, failed = failed)

    private fun show(vararg items: ChatItem) = rule.setContent {
        PickleTheme {
            ChatHomeScreen("삐뺘", ChatState(items = items.toList(), connection = ConnectionState.Online, loaded = true), {}, { _, _ -> }, {})
        }
    }

    @Test
    fun 내_말_뒤_답이_오기_전에는_입력_중_표시() {
        show(item("user"))
        rule.onNodeWithContentDescription("입력 중").assertExists()
    }

    @Test
    fun 답이_오면_표시가_없다() {
        show(item("user"), item("pickle"))
        rule.onNodeWithContentDescription("입력 중").assertDoesNotExist()
    }

    @Test
    fun 실패하면_표시가_없다() {
        show(item("user", failed = true))
        rule.onNodeWithContentDescription("입력 중").assertDoesNotExist()
    }

    @Test
    fun 동작_줄이기를_켜면_점이_움직이지_않는다() {
        rule.setContent {
            CompositionLocalProvider(LocalReduceMotion provides true) {
                PickleTheme { ChatHomeScreen("삐뺘", ChatState(items = listOf(item("user")), connection = ConnectionState.Online, loaded = true), {}, { _, _ -> }, {}) }
            }
        }
        rule.onNodeWithContentDescription("입력 중").assertExists()
        rule.onNodeWithTag(TYPING_MOVING_TAG).assertDoesNotExist()
    }

    @Test
    fun 휴대폰에서_애니메이션을_끄면_점이_움직이지_않는다() {
        Settings.Global.putFloat(ApplicationProvider.getApplicationContext<Context>().contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 0f)
        show(item("user"))
        rule.onNodeWithTag(TYPING_MOVING_TAG).assertDoesNotExist()
    }
}

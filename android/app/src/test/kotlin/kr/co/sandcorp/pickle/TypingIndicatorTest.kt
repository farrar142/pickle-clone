package kr.co.sandcorp.pickle

import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.protocol.ChatItem
import kr.co.sandcorp.pickle.protocol.ChatState
import kr.co.sandcorp.pickle.protocol.ConnectionState
import kr.co.sandcorp.pickle.ui.ChatHomeScreen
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
}

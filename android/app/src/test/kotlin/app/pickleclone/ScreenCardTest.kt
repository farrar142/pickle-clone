package app.pickleclone

import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.protocol.CardSnapshot
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import app.pickleclone.ui.CardsUi
import app.pickleclone.ui.ChatHomeScreen
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ScreenCardTest {
    @get:Rule
    val rule = createComposeRule()

    private val bundle = parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/screen-card.bundle.json").readText())!!

    private fun card(id: String, seq: Long) = ChatItem("m:$id", id, null, "pickle", "card", Json.parseToJsonElement("""{"cardId":"$id","bundleRef":"screen-card@1"}""").jsonObject, seq)

    private fun snap(target: String, text: String, button: String) = CardSnapshot(Json.parseToJsonElement("""{"target":"$target","text":"$text","buttonLabel":"$button"}"""), 1)

    @Test
    fun 만든_화면만_단추가_있고_누르면_그_화면이_열린다() {
        val state = ChatState(
            items = listOf(card("h", 1), card("n", 2)),
            loaded = true,
            cards = mapOf("h" to snap("history", "한 일에서 볼 수 있어요.", "한 일 열기"), "n" to snap("notifications", "알림 화면에서 바꿀 수 있어요.", "알림 열기")),
        )
        rule.setContent {
            PickleTheme { ChatHomeScreen("삐뺘", state, {}, { _, _ -> }, {}, cards = CardsUi(mapOf("screen-card@1" to bundle), holdMillis = 0)) }
        }
        rule.onNodeWithText("한 일에서 볼 수 있어요.").assertExists()
        rule.onNodeWithText("한 일 열기").assertDoesNotExist()
        rule.onNodeWithText("알림 열기").performClick()
        rule.onNodeWithText("작업 끝").assertExists()
    }

    @Test
    fun 보관함_카드를_누르면_보관함_탭이_열린다() {
        val state = ChatState(items = listOf(card("a", 1)), loaded = true, cards = mapOf("a" to snap("archive", "보관함에서 볼 수 있어요.", "보관함 열기")))
        rule.setContent {
            PickleTheme { ChatHomeScreen("삐뺘", state, {}, { _, _ -> }, {}, cards = CardsUi(mapOf("screen-card@1" to bundle), holdMillis = 0)) }
        }
        rule.onNodeWithText("보관함 열기").performClick()
        rule.onNodeWithText("아티팩트").assertExists()
    }
}

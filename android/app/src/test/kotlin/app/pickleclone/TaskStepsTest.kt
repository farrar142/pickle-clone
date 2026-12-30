package app.pickleclone

import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.protocol.CardSnapshot
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.ConnectionState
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

/** 채팅 작업 카드의 단계 점(명세 20 §4). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TaskStepsTest {
    @get:Rule
    val rule = createComposeRule()

    private fun show(status: String, plan: String?) {
        val item = ChatItem("m:m1", "m1", null, "pickle", "card", Json.parseToJsonElement("""{"cardId":"c1","bundleRef":"task-card@1"}""").jsonObject, 1)
        val extra = plan?.let { ""","plan":$it""" }.orEmpty()
        val state = Json.parseToJsonElement("""{"title":"맛집 조사","status":"$status","currentLabel":null,"startedAt":null,"finishedAt":null,"steps":[]$extra}""")
        val chat = ChatState(items = listOf(item), loaded = true, cards = mapOf("c1" to CardSnapshot(state, 1)), connection = ConnectionState.Online)
        val bundle = parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/task-card.bundle.json").readText())!!
        rule.setContent {
            PickleTheme { ChatHomeScreen("콩이", chat, {}, { _, _ -> }, {}, cards = CardsUi(mapOf("task-card@1" to bundle), "2026-12-31T00:00:00Z")) }
        }
        rule.onNodeWithText("맛집 조사").assertExists()
    }

    private fun dots(said: String) = rule.onNodeWithContentDescription(said)

    private fun noDots() = rule.onNodeWithContentDescription("단계", substring = true).assertDoesNotExist()

    @Test
    fun 단계가_있으면_끝난_만큼_보인다() {
        show("running", """{"segments":[33,33,34],"done":1}""")
        dots("3단계 중 1단계 끝").assertExists()
    }

    @Test
    fun 끝난_일은_다_채운다() {
        show("succeeded", """{"segments":[50,50],"done":1}""")
        dots("2단계 중 2단계 끝").assertExists()
    }

    @Test
    fun 실패하면_채우지_않고_그대로_둔다() {
        show("failed", """{"segments":[50,50],"done":1}""")
        dots("2단계 중 1단계 끝").assertExists()
    }

    @Test
    fun 옛_서버의_카드에는_점이_없다() {
        show("running", null)
        noDots()
    }

    @Test
    fun 다_찬_뒤에도_도는_일에는_점이_없다() {
        show("running", """{"segments":[50,50],"done":2}""")
        noDots()
    }
}

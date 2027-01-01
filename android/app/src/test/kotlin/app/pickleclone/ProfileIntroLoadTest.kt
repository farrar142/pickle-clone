package app.pickleclone

import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.BundleStore
import app.pickleclone.protocol.CardSnapshot
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.PickleApi
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.rememberCardsUi
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ProfileIntroLoadTest {
    @get:Rule
    val rule = createComposeRule()

    private val server = FakeServer()

    @After
    fun down() = server.shutdown()

    @Test
    fun 소개_초안을_불러오지_못하면_알리고_다시_시도한다() {
        val ref = "profile-intro-card@1"
        server.on("GET", "/v1/bundles/$ref", "{}", status = 500)
        val store = BundleStore(PickleApi(server.baseUrl), InMemorySessionStore())
        val item = ChatItem("m:m1", "m1", null, "pickle", "card", Json.parseToJsonElement("""{"cardId":"c1","bundleRef":"$ref"}""").jsonObject, 1)
        val state = Json.parseToJsonElement("""{"actionId":"a1","version":1,"bio":"가짜 소개","lightIntro":"","status":"open","statusText":null}""")
        val chat = ChatState(items = listOf(item), loaded = true, cards = mapOf("c1" to CardSnapshot(state, 1)))
        rule.setContent { PickleTheme { ChatHomeScreen("콩이", chat, {}, { _, _ -> }, {}, cards = rememberCardsUi(chat, store)) } }
        rule.waitUntil(5_000) { runCatching { rule.onNodeWithText("소개 초안을 불러오지 못했어요").assertExists() }.isSuccess }
        val before = server.count("/v1/bundles/$ref")
        server.on("GET", "/v1/bundles/$ref", """{"schema":1,"name":"profile-intro-card","version":1,"root":{"type":"Card","children":[]}}""")
        rule.onNodeWithText("다시 시도").performClick()
        rule.waitUntil(5_000) { server.count("/v1/bundles/$ref") > before }
        rule.waitForIdle()
        rule.onNodeWithText("소개 초안을 불러오지 못했어요").assertDoesNotExist()
    }
}

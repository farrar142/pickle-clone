package app.pickleclone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.interpreter.toValue
import app.pickleclone.protocol.ConnectFlow
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveCard
import app.pickleclone.ui.proactive.ProactiveUi
import app.pickleclone.ui.proactive.proactiveCardFor
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class CalendarAddCardTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val server = FakeServer()
    private val harness = Harness(server)
    private val flow = ConnectFlow(harness.api, harness.sessions, harness.store, server.baseUrl) { "fixed-verifier" }
    private val proactive = ProactiveServer(harness.api, harness.sessions, MutableSharedFlow<ServerEvent.Proactive>(), flow)

    @After
    fun down() = server.shutdown()

    @Test
    fun 넣기는_접근을_갱신한_뒤_보내고_실패하면_알린다() {
        harness.store.save(StoredSession("access", "refresh", "u1"))
        server.on("POST", "/v1/actions/a1/approve", """{"error":{"code":"version","message":"x"}}""", 409)
        val bundle = parseBundle(java.io.File(System.getProperty("pickle.fixtures"), "bundles/calendar-add-card.bundle.json").readText())!!
        val state = buildJsonObject {
            put("actionId", "a1"); put("version", 0); put("title", "일정에 넣을까요?")
            putJsonArray("rows") { addJsonObject { put("label", "제목"); put("value", "치과") } }
            put("source", null as String?); put("approveLabel", "일정에 넣기"); put("status", "open"); put("statusText", null as String?)
        }.toValue()
        var sentBeforeRenew: Int? = null
        rule.setContent {
            PickleTheme {
                val ui = ProactiveUi(server = proactive, keepAccess = { sentBeforeRenew = server.count("/v1/actions/a1/approve") })
                CompositionLocalProvider(LocalProactive provides ui) {
                    proactiveCardFor("calendar-add-card")!!(ProactiveCard(bundle, state, "2026-01-01T00:00:00.000Z") { true })
                }
            }
        }
        rule.onNodeWithText("닫기").assertExists()
        rule.onNodeWithText("일정에 넣기").performClick()
        rule.waitUntil(5_000) {
            rule.waitForIdle()
            server.count("/v1/actions/a1/approve") == 1
        }
        assertEquals(0, sentBeforeRenew)
        rule.waitUntil(5_000) { runCatching { rule.onNodeWithText("넣지 못했어요.").assertExists() }.isSuccess }
    }

    @Test
    fun 이미_바로_한_일정의_카드는_끝난_카드처럼_머리띠가_없다() {
        val bundle = parseBundle(java.io.File(System.getProperty("pickle.fixtures"), "bundles/calendar-add-card.bundle.json").readText())!!
        val state = buildJsonObject {
            put("actionId", "a1"); put("version", 0); put("title", "일정을 바꿨어요"); put("undo", true)
            putJsonArray("rows") { addJsonObject { put("label", "제목"); put("value", "치과") } }
            put("source", null as String?); put("approveLabel", "되돌리기"); put("status", "open"); put("statusText", null as String?)
        }.toValue()
        rule.setContent {
            PickleTheme { proactiveCardFor("calendar-add-card")!!(ProactiveCard(bundle, state, "2026-01-01T00:00:00.000Z") { true }) }
        }
        rule.onNodeWithText("되돌리기").assertExists()
        rule.onNodeWithText("확인해 주세요").assertDoesNotExist()
    }
}

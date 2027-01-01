package app.pickleclone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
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
@Config(sdk = [35], qualifiers = "w400dp-h1000dp")
class MailSendCardTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val server = FakeServer()
    private val harness = Harness(server)
    private val flow = ConnectFlow(harness.api, harness.sessions, harness.store, server.baseUrl) { "fixed-verifier" }
    private val proactive = ProactiveServer(harness.api, harness.sessions, MutableSharedFlow<ServerEvent.Proactive>(), flow)

    @After
    fun down() = server.shutdown()

    @Test
    fun 주소를_골라야_보내고_고른_것을_싣는다() {
        harness.store.save(StoredSession("access", "refresh", "u1"))
        server.on("POST", "/v1/actions/a1/approve", "{}")
        val bundle = parseBundle(java.io.File(System.getProperty("pickle.fixtures"), "bundles/mail-send-card.bundle.json").readText())!!
        val state = buildJsonObject {
            put("actionId", "a1"); put("version", 0); put("title", "메일을 보낼까요?"); put("account", "me@example.com")
            put("subject", "회의"); put("content", "본문입니다"); put("approveLabel", "보내기"); put("status", "open")
            putJsonObject("choice") {
                put("field", "to")
                putJsonArray("options") { add("a@example.com"); add("b@example.com") }
            }
        }.toValue()
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive, keepAccess = {})) {
                    proactiveCardFor("mail-send-card")!!(ProactiveCard(bundle, state, "2026-01-01T00:00:00.000Z") { true })
                }
            }
        }
        rule.onNodeWithText("본문입니다").assertExists()
        rule.onNodeWithText("보내기").assertIsNotEnabled()
        rule.onNodeWithText("b@example.com").performClick()
        rule.onNodeWithText("보내기").performClick()
        rule.waitUntil(5_000) {
            rule.waitForIdle()
            server.count("/v1/actions/a1/approve") == 1
        }
        assertEquals("""{"version":0,"pick":"b@example.com"}""", server.requests.last { it.path == "/v1/actions/a1/approve" }.body.readUtf8())
    }
}

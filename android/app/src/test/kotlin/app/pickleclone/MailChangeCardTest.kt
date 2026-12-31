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
class MailChangeCardTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val server = FakeServer()
    private val harness = Harness(server)
    private val flow = ConnectFlow(harness.api, harness.sessions, harness.store, server.baseUrl) { "fixed-verifier" }
    private val proactive = ProactiveServer(harness.api, harness.sessions, MutableSharedFlow<ServerEvent.Proactive>(), flow)

    @After
    fun down() = server.shutdown()

    @Test
    fun 뺀_줄을_실어_승인한다() {
        harness.store.save(StoredSession("access", "refresh", "u1"))
        server.on("POST", "/v1/actions/a1/approve", "{}")
        val bundle = parseBundle(java.io.File(System.getProperty("pickle.fixtures"), "bundles/mail-change-card.bundle.json").readText())!!
        val state = buildJsonObject {
            put("actionId", "a1"); put("version", 0); put("title", "메일 2통을 휴지통으로 옮길까요?"); put("removable", true)
            putJsonArray("items") {
                addJsonObject { put("key", "0-0"); put("from", "보낸이"); put("subject", "첫째 메일"); put("when", "12/31 09:00") }
                addJsonObject { put("key", "0-1"); put("from", "보낸이"); put("subject", "둘째 메일"); put("when", "12/31 10:00") }
            }
            put("approveLabel", "휴지통으로 옮기기"); put("status", "open")
        }.toValue()
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive, keepAccess = {})) {
                    proactiveCardFor("mail-change-card")!!(ProactiveCard(bundle, state, "2026-01-01T00:00:00.000Z") { true })
                }
            }
        }
        rule.onNodeWithText("둘째 메일").performClick()
        rule.onNodeWithText("휴지통으로 옮기기").performClick()
        rule.waitUntil(5_000) {
            rule.waitForIdle()
            server.count("/v1/actions/a1/approve") == 1
        }
        assertEquals("""{"version":0,"exclude":["0-1"]}""", server.requests.last { it.path == "/v1/actions/a1/approve" }.body.readUtf8())
    }
}

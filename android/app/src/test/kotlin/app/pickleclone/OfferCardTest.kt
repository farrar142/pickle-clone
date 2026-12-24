package app.pickleclone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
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
class OfferCardTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>(screenEffects())

    private val server = FakeServer()
    private val harness = Harness(server)
    private val flow = ConnectFlow(harness.api, harness.sessions, harness.store, server.baseUrl) { "fixed-verifier" }
    private val proactive = ProactiveServer(harness.api, harness.sessions, MutableSharedFlow<ServerEvent.Proactive>(), flow)

    @After
    fun down() = server.shutdown()

    @Test
    fun 매일_8시는_바로_받고_시각_바꾸기는_고른_시각을_보낸다() {
        harness.store.save(StoredSession("access", "refresh", "u1"))
        server.on("POST", "/v1/actions/a1/approve", "{}", 204)
        val bundle = parseBundle(java.io.File(System.getProperty("pickle.fixtures"), "bundles/offer-card.bundle.json").readText())!!
        val state = buildJsonObject {
            put("actionId", "a1"); put("version", 0); put("text", "구글을 연결했어요."); put("status", "open"); put("statusText", null as String?)
        }.toValue()
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive)) {
                    proactiveCardFor("offer-card")!!(ProactiveCard(bundle, state, "2026-01-01T00:00:00.000Z") { true })
                }
            }
        }
        fun sent(count: Int) = rule.waitUntil(5_000) {
            rule.waitForIdle()
            server.count("/v1/actions/a1/approve") == count
        }
        rule.onNodeWithText("괜찮아요").assertExists()
        rule.onNodeWithText("매일 8시에 받기").performClick()
        sent(1)
        rule.onNodeWithText("시각 바꾸기").performClick()
        rule.onNodeWithContentDescription("7 hours").performClick()
        rule.onNodeWithContentDescription("Select minutes", substring = true).performClick()
        rule.onNodeWithContentDescription("30 minutes").performClick()
        rule.onNodeWithText("이 시각에 받기").performScrollTo().performClick()
        sent(2)
        val bodies = server.requests.filter { it.path == "/v1/actions/a1/approve" }.map { it.body.clone().readUtf8() }
        assertEquals(listOf("""{"version":0}""", """{"version":0,"time":"07:30"}"""), bodies)
    }
}

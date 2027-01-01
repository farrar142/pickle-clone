package app.pickleclone

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.DataPrivacyScreen
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveUi
import kotlinx.coroutines.flow.MutableSharedFlow
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 명세 21 §16.23: 데이터와 개인 정보. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class DataPrivacyScreenTest {
    @get:Rule
    val rule = createComposeRule()

    private val fake = FakeServer()

    @After
    fun down() = fake.shutdown()

    @Test
    fun 개선_참여를_켜고_설정된_메일만_보인다() {
        fake.on("GET", "/v1/privacy", """{"improve":false,"requestEmail":"help@example.com","policyUrl":null}""")
        fake.on("PUT", "/v1/privacy/improve", "", 204)
        val api = PickleApi(fake.baseUrl)
        val sessions = SessionManager(api, InMemorySessionStore().apply { save(StoredSession("a", "r", "u1")) })
        val server = ProactiveServer(api, sessions, MutableSharedFlow<ServerEvent.Proactive>())
        rule.setContent { PickleTheme { CompositionLocalProvider(LocalProactive provides ProactiveUi(server = server)) { DataPrivacyScreen() } } }
        rule.waitUntil(5_000) { rule.onAllNodesWithText("피클 개선에 함께하기").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("피클 개선에 함께하기").assertIsOff().performClick()
        rule.waitUntil(5_000) { fake.requests.any { it.method == "PUT" } }
        rule.onNodeWithText("피클 개선에 함께하기").assertIsOn()
        assertEquals("""{"on":true}""", fake.requests.single { it.method == "PUT" }.body.readUtf8())
        rule.onNodeWithText("help@example.com").assertExists()
        rule.onNodeWithText("개인정보 처리방침(웹)").assertDoesNotExist()
    }
}

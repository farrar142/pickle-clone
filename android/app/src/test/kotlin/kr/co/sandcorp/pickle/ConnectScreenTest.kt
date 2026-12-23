package kr.co.sandcorp.pickle

import androidx.activity.ComponentActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.runBlocking
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.protocol.ConnectFlow
import kr.co.sandcorp.pickle.protocol.ProactiveServer
import kr.co.sandcorp.pickle.protocol.ServerEvent
import kr.co.sandcorp.pickle.ui.proactive.ConnectOverlay
import kr.co.sandcorp.pickle.ui.proactive.ConnectSection
import kr.co.sandcorp.pickle.ui.proactive.LocalProactive
import kr.co.sandcorp.pickle.ui.proactive.ProactiveUi
import kr.co.sandcorp.pickle.protocol.ConnectRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ConnectScreenTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>(screenEffects())

    private val server = FakeServer()
    private val node = FakeVault(server)
    private val harness = Harness(server)
    private val vault = node.vault(harness)
    private val flow = ConnectFlow(harness.api, harness.sessions, harness.store, server.baseUrl) { "fixed-verifier" }
    private val proactive = ProactiveServer(harness.api, harness.sessions, MutableSharedFlow<ServerEvent.Proactive>(), flow)

    @After
    fun down() = server.shutdown()

    private fun show(content: @Composable () -> Unit) = rule.setContent {
        PickleTheme { CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive), content) }
    }

    private fun awaitText(text: String) = rule.waitUntilExactlyOneExists(hasText(text), 5_000)

    @Test
    fun 동의하고_연결을_눌러야_키를_확인하고_동의_화면을_연다() {
        runBlocking { assertNull(vault.createKey()) }
        server.on("POST", "/v1/connections/google/start", """{"url":"https://accounts.example.test/consent"}""")
        flow.open(ConnectRequest())
        show { ConnectOverlay(vault) }
        rule.onNodeWithText("읽는 범위").assertExists()
        assertEquals(0, server.count("/v1/connections/google/start"))
        rule.onNodeWithText("동의하고 연결").performScrollTo().performClick()
        rule.waitUntil(5_000) { flow.request.value == null }
        assertEquals("https://accounts.example.test/consent", shadowOf(rule.activity).nextStartedActivity.dataString)
        // 시작 전에 접근을 갱신한다.
        assertEquals("renew", node.types.last())
    }

    @Test
    fun 키가_없으면_키_만들기가_먼저다() {
        flow.open(ConnectRequest())
        show { ConnectOverlay(vault) }
        rule.onNodeWithText("동의하고 연결").performScrollTo().performClick()
        rule.waitUntil(5_000) { vault.setupOpen.value }
        assertEquals(0, server.count("/v1/connections/google/start"))
    }

    @Test
    fun 기능이_꺼진_서버에서는_아무것도_없고_켜져_있으면_목록이_보인다() {
        server.on("GET", "/v1/connections", """{"available":[],"connections":[]}""")
        show { ConnectSection(vault) {} }
        rule.waitUntil(5_000) { server.count("/v1/connections") >= 1 }
        rule.waitForIdle()
        rule.onNodeWithText("연결한 서비스가 없어요").assertDoesNotExist()
        rule.onNodeWithText("연결 추가").assertDoesNotExist()
    }

    @Test
    fun 읽는_중인_연결은_진행을_보이고_끊기는_확인한다() {
        server.on("GET", "/v1/connections", """{"available":["google"],"connections":[{"id":"c1","provider":"google","accountEmail":"a@example.test","mailOn":true,"calendarOn":true,"status":"connected","sync":{"status":"reading","done":2,"total":9}}]}""")
        server.on("DELETE", "/v1/connections/c1", "{}", 202)
        show { ConnectSection(vault) {} }
        awaitText("읽는 중 2/9")
        rule.onNodeWithText("그만 읽기").assertExists()
        rule.onNodeWithText("연결 끊기").performClick()
        assertEquals(0, server.count("/v1/connections/c1"))
        rule.onNodeWithText("a@example.test 연결을 끊을까요?").assertExists()
        rule.onNodeWithText("기억도 지우기").assertExists()
    }
}

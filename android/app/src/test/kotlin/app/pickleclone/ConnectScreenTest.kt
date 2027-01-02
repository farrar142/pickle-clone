package app.pickleclone

import androidx.compose.ui.Modifier
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.Column
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.McpServer
import app.pickleclone.protocol.ConnectFlow
import app.pickleclone.protocol.ConnectRequest
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.ui.LocalNotYet
import app.pickleclone.ui.NotYet
import app.pickleclone.ui.proactive.ConnectOverlay
import app.pickleclone.ui.proactive.ConnectSection
import app.pickleclone.ui.proactive.FinanceSection
import app.pickleclone.ui.proactive.McpSection
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveUi
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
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
    val rule = createAndroidComposeRule<ComponentActivity>()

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
        rule.onAllNodesWithText("기억은 남아요", substring = true).assertCountEquals(1)
        assertEquals(0, server.count("/v1/connections/google/start"))
        rule.onNodeWithText("동의하고 연결").performClick()
        rule.waitUntil(5_000) { flow.request.value == null }
        assertEquals("https://accounts.example.test/consent", shadowOf(rule.activity).nextStartedActivity.dataString)
        // 시작 전에 접근을 갱신한다.
        assertEquals("renew", node.types.last())
    }

    @Test
    fun 보관함이_없는_아이폰은_연결을_누르면_아직_쓸_수_없다고_답한다() {
        flow.open(ConnectRequest())
        show { CompositionLocalProvider(LocalNotYet provides NotYet.entries.toSet()) { ConnectOverlay(null) } }
        rule.onNodeWithText("아이폰에서는 아직 쓸 수 없어요").assertExists()
    }

    @Test
    fun 키가_없으면_키_만들기가_먼저다() {
        flow.open(ConnectRequest())
        show { ConnectOverlay(vault) }
        rule.onNodeWithText("동의하고 연결").performClick()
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
    fun MCP_서버_줄은_상태를_보이고_토큰은_가린_칸으로_받고_끊기는_확인한다() {
        runBlocking { assertNull(vault.createKey()) }
        server.on("GET", "/v1/mcp/servers", """{"servers":[{"id":"notion","name":"Notion","auth":"oauth","status":"connected"},{"id":"tool","name":"Tool","auth":"token","status":"none"}]}""")
        server.on("POST", "/v1/mcp/tool/connect", "{}")
        show { McpSection(vault) }
        awaitText("Notion")
        rule.onNodeWithText("연결됨").assertExists()
        rule.onNodeWithText("연결").performClick()
        rule.onNodeWithContentDescription("액세스 토큰").performTextInput("secret-token")
        rule.onAllNodesWithText("연결")[1].performClick()
        // 토큰 칸이 닫히면 요청이 끝나 끊기 버튼이 다시 눌린다.
        rule.waitUntilDoesNotExist(hasContentDescription("액세스 토큰"), 5_000)
        assertEquals(1, server.count("/v1/mcp/tool/connect"))
        rule.onNodeWithText("끊기").performClick()
        rule.onNodeWithText("Notion 연결을 끊을까요?").assertExists()
        assertEquals(0, server.count("/v1/mcp/notion"))
    }

    @Test
    fun 금융_계좌는_업체가_있는_서버에만_보이고_끝_네_자리와_끊기_확인을_둔다() {
        server.on("GET", "/v1/finance", """{"available":true,"connections":[{"id":"f1","institution":"시험 은행","status":"connected","accounts":[{"name":"입출금 통장","kind":"bank","last4":"4455"}],"peerShare":"never"}]}""")
        show { FinanceSection(vault) }
        awaitText("시험 은행")
        rule.onNodeWithText("은행 · 입출금 통장 ••••4455").assertExists()
        rule.onNodeWithText("계좌 연결").assertExists()
        rule.onNodeWithText("연결 끊기").performClick()
        rule.onNodeWithText("시험 은행 연결을 끊을까요?", substring = true).assertExists()
        assertEquals(0, server.count("/v1/finance/f1"))
    }

    @Test
    fun 금융_업체가_없는_서버에는_아무것도_없다() {
        server.on("GET", "/v1/finance", """{"available":false,"connections":[]}""")
        show { FinanceSection(vault) }
        rule.waitUntil(5_000) { server.count("/v1/finance") >= 1 }
        rule.waitForIdle()
        rule.onNodeWithText("금융 계좌").assertDoesNotExist()
    }

    @Test
    fun 읽는_중인_연결은_진행을_보이고_끊기는_확인한다() {
        server.on("GET", "/v1/connections", """{"available":["google"],"connections":[{"id":"c1","provider":"google","accountEmail":"a@example.test","mailOn":true,"calendarOn":true,"status":"connected","sync":{"status":"reading","done":2,"total":9}}]}""")
        server.on("DELETE", "/v1/connections/c1", "{}", 202)
        show { Column(Modifier.verticalScroll(rememberScrollState())) { ConnectSection(vault) {} } }
        awaitText("읽는 중 2/9")
        rule.onNodeWithText("지금 읽기 멈추기").assertExists()
        rule.onNodeWithText("연결 끊기").performScrollTo().performClick()
        assertEquals(0, server.count("/v1/connections/c1"))
        rule.onNodeWithText("a@example.test 연결을 끊을까요?").assertExists()
        // 기본은 꺼져 있고, 켜야 되돌릴 수 없다는 줄이 보인다.
        rule.onNodeWithText("기억도 지우기").assertIsOff()
        rule.onNodeWithText("기억에 남은 일은 피클 프로필의 「함께한 추억」에서 지울 수 있어요.").assertExists()
        rule.onNodeWithText("이 계정에서 알게 된 기억을 지워요. 되돌릴 수 없어요.").assertDoesNotExist()
        rule.onNodeWithText("기억도 지우기").performClick()
        rule.onNodeWithText("이 계정에서 알게 된 기억을 지워요. 되돌릴 수 없어요.").assertExists()
    }

    @Test
    fun 연결마다_상대에게_말할지를_고른다() {
        server.on("GET", "/v1/connections", """{"available":["google"],"connections":[{"id":"c1","provider":"google","accountEmail":"a@example.test","mailOn":true,"calendarOn":true,"status":"connected","peerShare":"never"}]}""")
        server.on("PATCH", "/v1/connections/c1", "{}")
        show { Column(Modifier.verticalScroll(rememberScrollState())) { ConnectSection(vault) {} } }
        awaitText("말하지 않음")
        rule.onNodeWithText("말하지 않음").assertIsSelected()
        rule.onNodeWithText("상대에게 말하기 ⓘ").performScrollTo().performClick()
        awaitText("일정·메일 원문은 전하지 않고, 거기서 기억한 것만")
        rule.onNodeWithText("공개 범위에 따라").performScrollTo().performClick()
        rule.waitUntil(5_000) { server.count("/v1/connections/c1") == 1 }
        assertTrue(server.requests.last { it.path == "/v1/connections/c1" }.body.clone().readUtf8().contains("\"peerShare\":\"by_level\""))
    }

    @Test
    fun 연결마다_동작별로_허용이나_먼저_묻기를_고른다() {
        server.on("GET", "/v1/connections", """{"available":["google"],"connections":[{"id":"c1","provider":"google","accountEmail":"a@example.test","mailOn":true,"calendarOn":true,"status":"connected","actions":{"eventAdd":"allow","eventChange":"allow","eventDelete":"allow","inviteReply":"ask"}}]}""")
        server.on("PATCH", "/v1/connections/c1", "{}")
        show { Column(Modifier.verticalScroll(rememberScrollState())) { ConnectSection(vault) {} } }
        awaitText("일정 지우기")
        rule.onNodeWithContentDescription("초대에 답하기 · 먼저 묻기").assertIsSelected()
        rule.onNodeWithContentDescription("일정 지우기 · 먼저 묻기").performScrollTo().performClick()
        rule.waitUntil(5_000) { server.count("/v1/connections/c1") == 1 }
        assertTrue(server.requests.last { it.path == "/v1/connections/c1" }.body.clone().readUtf8().contains("\"actions\":{\"eventDelete\":\"ask\"}"))
    }

    @Test
    fun 네이버_비밀번호는_암호화_기록으로만_나간다() {
        runBlocking { assertNull(vault.createKey()) }
        server.on("GET", "/v1/connections", """{"available":["naver"],"connections":[]}""")
        server.on("POST", "/v1/connections/naver", "{}", 202)
        flow.open(ConnectRequest(ConnectRequest.NAVER))
        show { ConnectOverlay(vault) }
        rule.onNodeWithText("이 비밀번호로는 메일 전체에 접근할 수 있어요. 메일은 카드를 눌러야 보내요").assertExists()
        assertTrue(rule.activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
        rule.onNodeWithContentDescription("네이버 메일 주소").performScrollTo().performTextInput("Someone")
        rule.onNodeWithContentDescription("애플리케이션 비밀번호").performScrollTo().performTextInput("ABCD EFGH JKLM")
        rule.onNodeWithText("동의하고 연결").performClick()
        rule.waitUntil(5_000) { server.count("/v1/connections/naver") == 1 }
        rule.waitUntilExactlyOneExists(hasText("네이버에 확인하고 있어요"), 5_000)
        rule.runOnIdle { flow.onUpdated(ConnectRequest.NAVER) }
        rule.waitUntil(5_000) { flow.request.value == null }
        val body = server.requests.last { it.path == "/v1/connections/naver" }.body.clone().readUtf8()
        assertTrue(body.contains(""""email":"someone@naver.com""""))
        assertTrue(body.contains(""""record":{"""))
        assertTrue(body.contains(""""bind":""""))
        assertFalse(body.contains("ABCD"))
        assertEquals("renew", node.types.last())
    }

    @Test
    fun 네이버_로그인에_실패하면_주소를_남기고_비밀번호를_비운_채_남는다() {
        runBlocking { assertNull(vault.createKey()) }
        server.on("GET", "/v1/connections", """{"available":["naver"],"connections":[]}""")
        server.on("POST", "/v1/connections/naver", "{}", 202)
        flow.open(ConnectRequest(ConnectRequest.NAVER))
        show { ConnectOverlay(vault) }
        rule.onNodeWithContentDescription("네이버 메일 주소").performScrollTo().performTextInput("someone")
        rule.onNodeWithContentDescription("애플리케이션 비밀번호").performScrollTo().performTextInput("abcdefgh")
        rule.onNodeWithText("동의하고 연결").performClick()
        rule.waitUntilExactlyOneExists(hasText("네이버에 확인하고 있어요"), 5_000)
        rule.runOnIdle { flow.onFailed("auth", ConnectRequest.NAVER) }
        awaitText("네이버에 로그인하지 못했어요. 2단계 인증, IMAP 사용 설정, 애플리케이션 비밀번호를 확인해 주세요.")
        rule.onNodeWithText("someone").assertExists()
        rule.waitUntil(5_000) { runCatching { rule.onNodeWithText("동의하고 연결").assertIsDisplayed() }.isSuccess }
        // 비밀번호가 비어 있어 다시 누를 수 없다.
        rule.onNodeWithText("동의하고 연결").assertIsNotEnabled()
        assertNull(flow.problem.value)
    }

    @Test
    fun 연결에_실패하면_창_제목에_그_계정이_보인다() {
        server.on("POST", "/v1/connections/naver", "{}", 202)
        show { ConnectOverlay(vault) }
        rule.runOnIdle {
            runBlocking { flow.connectNaver(ConnectRequest(ConnectRequest.NAVER), "n@example.test", JsonObject(emptyMap()), "bind") }
            flow.leaveNaver()
            flow.onFailed("in_use", ConnectRequest.NAVER)
        }
        awaitText("n@example.test 계정을 연결하지 못했어요")
    }

    @Test
    fun 허락하지_않은_쪽은_바로_보이고_읽을_것이_없으면_읽는_중이_없다() {
        server.on("GET", "/v1/connections", """{"available":["google"],"connections":[{"id":"c1","provider":"google","accountEmail":"a@example.test","mailOn":false,"calendarOn":true,"status":"connected","granted":{"mail":false,"calendar":true},"sync":{"status":"queued","done":0,"total":0}}]}""")
        show { ConnectSection(vault) {} }
        awaitText("메일 허용하지 않음")
        rule.onNodeWithText("다시 연결").assertExists()
        rule.onNodeWithText("읽는 중 0/0").assertDoesNotExist()
        rule.onNodeWithText("지금 읽기 멈추기").assertDoesNotExist()
    }

    @Test
    fun 네이버를_켜기_전에는_새_연결_줄이_구글뿐이고_누르면_바로_연다() {
        server.on("GET", "/v1/connections", """{"available":["google","naver"],"connections":[]}""")
        var opened: String? = null
        show { ConnectSection(vault, naverReady = false) { opened = it } }
        awaitText("구글")
        rule.onNodeWithText("네이버 메일").assertDoesNotExist()
        rule.onNodeWithText("구글").performClick()
        assertEquals("connect:google:", opened)
    }

    @Test
    fun 연결한_계정이_있어도_새_연결_줄로_둘째_계정을_연결한다() {
        server.on("GET", "/v1/connections", """{"available":["google","naver"],"connections":[{"id":"c1","provider":"google","accountEmail":"a@example.test","mailOn":true,"calendarOn":true,"status":"connected"}]}""")
        var opened: String? = null
        show { Column(Modifier.verticalScroll(rememberScrollState())) { ConnectSection(vault, naverReady = true) { opened = it } } }
        awaitText("지메일·캘린더를 읽어요")
        rule.onNodeWithText("지메일·캘린더를 읽어요").performScrollTo().performClick()
        assertEquals("connect:google:", opened)
        rule.onNodeWithText("네이버 메일").assertHeightIsAtLeast(48.dp).performScrollTo().performClick()
        assertEquals("connect:naver:", opened)
    }

    @Test
    fun MCP_만_연결돼_있으면_빈_상태_글이_없다() {
        server.on("GET", "/v1/connections", """{"available":["google"],"connections":[]}""")
        show { ConnectSection(vault, mcp = listOf(McpServer("notion", "Notion", "oauth", "connected"))) {} }
        awaitText("구글")
        rule.onNodeWithText("연결한 서비스가 없어요").assertDoesNotExist()
    }

    @Test
    fun 연결하려다_키_만들기를_닫으면_까닭을_알린다() {
        flow.open(ConnectRequest())
        show { ConnectOverlay(vault) }
        rule.onNodeWithText("동의하고 연결").performClick()
        rule.waitUntil(5_000) { vault.setupOpen.value }
        vault.dismissSetup()
        awaitText("암호화 키를 만들어야 연결할 수 있어요")
    }
}

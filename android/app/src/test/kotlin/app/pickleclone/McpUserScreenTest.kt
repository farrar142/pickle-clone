package app.pickleclone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.interpreter.toValue
import app.pickleclone.protocol.ConnectFlow
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.ui.proactive.ConnectSection
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.LocalSayInChat
import app.pickleclone.ui.proactive.ProactiveCard
import app.pickleclone.ui.proactive.ProactiveUi
import app.pickleclone.ui.proactive.proactiveCardFor
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 직접 추가하는 MCP 서버의 카드와 「연결 추가」(명세 19 §4). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class McpUserScreenTest {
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

    private fun await(text: String) = rule.waitUntil(5_000) { runCatching { rule.onNodeWithText(text).assertExists() }.isSuccess }

    @Test
    fun 카드는_누른_뒤에_연결하고_다른_곳의_로그인을_알린다() {
        runBlocking { assertNull(vault.createKey()) }
        server.on("POST", "/v1/mcp/user-servers", """{"kind":"device","serverId":"u-abcd1234","userCode":"ABCD-EFGH","verificationUri":"https://login.example.test/device","authHost":"login.example.test"}""")
        val bundle = parseBundle(java.io.File(System.getProperty("pickle.fixtures"), "bundles/mcp-add-card.bundle.json").readText())!!
        val state = buildJsonObject {
            put("actionId", "a1"); put("version", 0); put("name", "회사 위키"); put("url", "https://wiki.example.test/mcp"); put("host", "wiki.example.test")
            put("serverId", null as String?); put("status", "open"); put("statusText", null as String?)
        }.toValue()
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive)) {
                    proactiveCardFor("mcp-add-card")!!(ProactiveCard(bundle, state, "2026-01-01T00:00:00.000Z", vault) { true })
                }
            }
        }
        rule.onNodeWithText("https://wiki.example.test/mcp").assertExists()
        assertEquals(0, server.count("/v1/mcp/user-servers"))
        rule.onNodeWithText("연결").performClick()
        await("ABCD-EFGH")
        rule.onNodeWithText("회사 위키가 login.example.test 로그인을 요청해요").assertExists()
        rule.onNodeWithText("로그인 열기").assertExists()
        assertEquals(1, server.count("/v1/mcp/user-servers"))
    }

    @Test
    fun 연결_추가에서_찾지_못하면_채팅에_말한다() {
        server.on("GET", "/v1/connections", """{"available":["google"],"connections":[]}""")
        server.on("GET", "/v1/features", """{"mcpUserServers":true}""")
        server.on("GET", "/v1/mcp/servers", """{"servers":[{"id":"notion","name":"Notion","auth":"oauth","status":"none"}]}""")
        var said: String? = null
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive), LocalSayInChat provides { said = it }) {
                    ConnectSection(vault) {}
                }
            }
        }
        await("연결 추가")
        rule.waitUntil(5_000) { server.count("/v1/mcp/servers") >= 1 }
        rule.onNodeWithText("연결 추가").performClick()
        rule.onNodeWithContentDescription("서비스 찾기").performTextInput("Linear")
        rule.onNodeWithText("Linear 연결 추가").performScrollTo().performClick()
        assertEquals("Linear 연결하고 싶어", said)
    }
}

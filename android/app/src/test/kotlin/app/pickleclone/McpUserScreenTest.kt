package app.pickleclone

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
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
import app.pickleclone.ui.proactive.McpSection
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
    fun 서버_브라우저가_있으면_연결_작업으로_로그인한다() {
        runBlocking { assertNull(vault.createKey()) }
        server.on("GET", "/v1/features", """{"mcpUserServers":true,"mcpServerBrowser":true}""")
        server.on("POST", "/v1/mcp/user-servers", """{"kind":"task","serverId":"u-abcd1234","taskId":"t1"}""")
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
        rule.onNodeWithText("연결").performClick()
        await("연결 작업에서 로그인해요")
        rule.onNodeWithText("로그인 열기").assertDoesNotExist()
        val sent = server.requests.single { it.path == "/v1/mcp/user-servers" }.body.clone().readUtf8()
        assert("\"browser\":\"server\"" in sent) { sent }
    }

    @Test
    fun 읽기는_따로_허락받지_않고_연결_화면의_스위치로_묻게_한다() {
        val allowed = "/v1/mcp/user-servers/u-abcd1234/allowed"
        server.on("GET", "/v1/mcp/servers", """{"servers":[{"id":"u-abcd1234","name":"회사 위키","auth":"none","status":"connected","user":true,"skippedTools":1,"readTools":[{"name":"search","title":"검색","hash":"h1","allowed":false}]}]}""")
        server.on("PUT", allowed, "{}")
        val bundle = parseBundle(java.io.File(System.getProperty("pickle.fixtures"), "bundles/mcp-add-card.bundle.json").readText())!!
        val done = buildJsonObject {
            put("actionId", "a1"); put("version", 1); put("name", "회사 위키"); put("url", "https://wiki.example.test/mcp"); put("host", "wiki.example.test")
            put("serverId", "u-abcd1234"); put("status", "done"); put("statusText", null as String?)
        }.toValue()
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive)) {
                    Column {
                        proactiveCardFor("mcp-add-card")!!(ProactiveCard(bundle, done, "2026-01-01T00:00:00.000Z", vault) { true })
                        McpSection(vault)
                    }
                }
            }
        }
        // 카드와 연결 화면이 서버를 읽은 뒤에도 카드는 묻지 않는다.
        rule.waitUntil(5_000) { rule.onAllNodesWithText("쓸 수 없어 뺀 도구 1개", substring = true).fetchSemanticsNodes().size == 2 }
        rule.onNodeWithText("허락").assertDoesNotExist()
        rule.onNodeWithText("읽기는 묻지 않기").performClick()
        rule.waitUntil(5_000) { server.count(allowed) == 1 }
        assertEquals("""{"tools":[{"name":"search","hash":"h1"}]}""", server.requests.first { it.path == allowed }.body.readUtf8())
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
        rule.onNodeWithContentDescription("서비스 이름이나 MCP 서버 주소").performTextInput("Linear")
        rule.onNodeWithText("Linear 연결 추가").performScrollTo().performClick()
        assertEquals("Linear 연결하고 싶어", said)
    }

    @Test
    fun 키를_만들고_돌아오면_누르던_연결을_이어_한다() {
        server.on("POST", "/v1/mcp/user-servers", """{"kind":"token","serverId":"u-abcd1234"}""")
        val bundle = parseBundle(java.io.File(System.getProperty("pickle.fixtures"), "bundles/mcp-add-card.bundle.json").readText())!!
        val state = buildJsonObject {
            put("actionId", "a1"); put("version", 0); put("name", "wiki.example.test"); put("url", "https://wiki.example.test/mcp"); put("host", "wiki.example.test")
            put("serverId", null as String?); put("status", "open"); put("statusText", "이미 연결돼 있어요"); put("connected", true)
        }.toValue()
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive)) {
                    proactiveCardFor("mcp-add-card")!!(ProactiveCard(bundle, state, "2026-01-01T00:00:00.000Z", vault) { true })
                }
            }
        }
        // 이름과 호스트가 같으면 한 번만 보인다.
        rule.onNodeWithText("wiki.example.test").assertExists()
        rule.onNodeWithText("다시 연결").performClick()
        rule.waitUntil(5_000) { vault.setupOpen.value }
        assertEquals(0, server.count("/v1/mcp/user-servers"))
        runBlocking { assertNull(vault.createKey()) }
        vault.closeSetup()
        rule.waitUntil(5_000) { server.count("/v1/mcp/user-servers") >= 1 }
        assertEquals(1, server.count("/v1/mcp/user-servers"))
    }

    @Test
    fun 주소를_치면_주소의_서버를_연결하자고_채팅에_말한다() {
        server.on("GET", "/v1/connections", """{"available":["google"],"connections":[]}""")
        server.on("GET", "/v1/features", """{"mcpUserServers":true}""")
        server.on("GET", "/v1/mcp/servers", """{"servers":[]}""")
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
        rule.onNodeWithContentDescription("서비스 이름이나 MCP 서버 주소").performTextInput("mcp.example.com/mcp")
        rule.onNodeWithText("이 주소의 MCP 서버 연결").performScrollTo().performClick()
        assertEquals("mcp.example.com/mcp 연결하고 싶어", said)
    }
}

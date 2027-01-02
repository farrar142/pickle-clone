package app.pickleclone

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.interpreter.toValue
import app.pickleclone.protocol.ConnectFlow
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.ui.proactive.ConnectList
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.LocalSayInChat
import app.pickleclone.ui.proactive.McpSection
import app.pickleclone.ui.proactive.ProactiveCard
import app.pickleclone.ui.proactive.ProactiveUi
import app.pickleclone.ui.proactive.proactiveCardFor
import app.pickleclone.vault.VaultResult
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 직접 추가하는 MCP 서버의 카드와 「연결 추가」(명세 19 §4, 23 §2). */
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
            put("serverId", null as String?); put("status", "open"); put("statusText", null as String?); put("source", "registry")
        }.toValue()
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive)) {
                    proactiveCardFor("mcp-add-card")!!(ProactiveCard(bundle, state, "2026-01-01T00:00:00.000Z", vault) { true })
                }
            }
        }
        rule.onNodeWithText("https://wiki.example.test/mcp").assertExists()
        rule.onNodeWithText("찾은 주소예요").assertExists()
        rule.onNodeWithText("출처: 레지스트리").assertExists()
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
    fun 연결_추가는_시트_없이_채팅에_말하고_검색에_없으면_그_이름을_보낸다() {
        server.on("GET", "/v1/connections", """{"available":["google"],"connections":[]}""")
        server.on("GET", "/v1/features", """{"mcpUserServers":true}""")
        server.on("GET", "/v1/mcp/servers", """{"servers":[{"id":"notion","name":"Notion","auth":"oauth","status":"none"}]}""")
        var said: String? = null
        show { said = it }
        await("연결 추가")
        await("Notion")
        rule.onNodeWithText("연결 추가").performScrollTo().performClick()
        assertEquals("내가 쓰는 서비스를 연결하고 싶어.", said)

        // 검색은 두 구획의 줄을 함께 거른다.
        search("noti")
        rule.onNodeWithText("Notion").assertExists()
        rule.onNodeWithText("구글").assertDoesNotExist()
        rule.onNodeWithText("noti 연결 추가").assertDoesNotExist()
        search("Linear")
        rule.onNodeWithText("Notion").assertDoesNotExist()
        rule.onNodeWithText("Linear 연결 추가").performScrollTo().performClick()
        assertEquals("Linear 연결하고 싶어", said)
    }

    @Test
    fun 직접_추가할_수_없는_서버에는_목록의_줄과_부탁하는_줄만_있다() {
        server.on("GET", "/v1/connections", """{"available":["google"],"connections":[]}""")
        server.on("GET", "/v1/features", """{"connectRequests":true}""")
        server.on("GET", "/v1/mcp/servers", """{"servers":[]}""")
        show { }
        await("구글")
        rule.onNodeWithText("연결 추가").assertDoesNotExist()
        search("Linear")
        await("「Linear」 연결 부탁하기")
        rule.onNodeWithText("Linear 연결 추가").assertDoesNotExist()
    }

    private fun show(say: (String) -> Unit) {
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive), LocalSayInChat provides say) {
                    Column(Modifier.verticalScroll(rememberScrollState())) { ConnectList(vault) {} }
                }
            }
        }
    }

    private fun search(text: String) {
        rule.onNodeWithContentDescription("서비스 이름").performScrollTo().performTextReplacement(text)
        rule.waitForIdle()
    }

    /** 키 칸이 열린 카드. [secretId] 는 말로 고른 비밀 정보다. */
    private fun keyCard(secretId: String? = null) {
        val bundle = parseBundle(java.io.File(System.getProperty("pickle.fixtures"), "bundles/mcp-add-card.bundle.json").readText())!!
        val state = buildJsonObject {
            put("actionId", "a1"); put("version", 0); put("name", "회사 위키"); put("url", "https://wiki.example.test/mcp"); put("host", "wiki.example.test")
            put("serverId", "u-abcd1234"); put("status", "open"); put("statusText", null as String?); put("key", true)
            secretId?.let { put("secretId", it) }
        }.toValue()
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive)) {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        proactiveCardFor("mcp-add-card")!!(ProactiveCard(bundle, state, "2026-01-01T00:00:00.000Z", vault) { true })
                    }
                }
            }
        }
    }

    /** 지금 키로 저장한 비밀 정보들. 이름과 적어 둔 사이트. */
    private fun savedSecrets(vararg secrets: Pair<String, String>) {
        val keyId = runBlocking { (vault.status() as VaultResult.Ok).value.overview.key!!.keyId }
        node.items = secrets.withIndex().joinToString(",", "[", "]") { (i, it) ->
            val sites = if (it.second.isEmpty()) "[]" else """["${it.second}"]"""
            """{"id":"s${i + 1}","keyId":"$keyId","kind":"secret","label":"${it.first}","sites":$sites,"record":{"v":1,"id":"r${i + 1}","user_id":"u","key_id":"$keyId","custody":"user","kind":"vault_secret","provider":"","nonce":"","ct":""}}"""
        }
    }

    private fun sent(path: String) = server.requests.last { it.path == path }.body.readUtf8()

    @Test
    fun 키_칸이_열린_카드는_말로_고른_비밀_정보로_바로_연결하고_확인_중에도_다시_누를_수_있다() {
        runBlocking { assertNull(vault.createKey()) }
        savedSecrets("위키 키" to "example.test", "다른 곳 키" to "other.example.test", "어디서나 키" to "")
        server.on("POST", "/v1/mcp/user-servers", """{"kind":"pending","serverId":"u-abcd1234"}""")
        keyCard(secretId = "s1")
        await("저장한 비밀 정보로 연결")
        rule.onNodeWithText("위키 키").assertIsSelected()
        rule.onNodeWithText("어디서나 키").assertExists()
        rule.onNodeWithText("다른 곳 키").assertDoesNotExist()
        assertEquals(0, server.count("/v1/mcp/user-servers"))

        rule.onNodeWithText("연결").performScrollTo().performClick()
        rule.waitUntil(5_000) { server.count("/v1/mcp/user-servers") == 1 }
        val body = sent("/v1/mcp/user-servers")
        assertTrue(body, "\"secretId\":\"s1\"" in body && "token" !in body)
        // 결과는 카드에 온다. 실패해 카드가 열린 채면 그대로 다시 누른다.
        rule.waitUntil(5_000) { runCatching { rule.onNodeWithText("연결").assertIsEnabled() }.isSuccess }
        rule.onNodeWithText("위키 키").assertIsSelected()
    }

    @Test
    fun 카드에_넣은_키를_보내고_맞는_비밀_정보가_없으면_사이트를_더하라고_알린다() {
        runBlocking { assertNull(vault.createKey()) }
        savedSecrets("다른 곳 키" to "other.example.test")
        server.on("POST", "/v1/mcp/user-servers", """{"kind":"connected","serverId":"u-abcd1234"}""")
        keyCard()
        await("이 서버에 쓸 수 있는 비밀 정보가 없어요. 「추가 비밀 정보」에서 사이트를 더해 주세요")
        rule.onNodeWithText("연결").assertIsNotEnabled()
        rule.onNodeWithContentDescription("액세스 토큰").performTextInput("fake-typed-key")
        rule.onNodeWithText("연결").performScrollTo().performClick()
        rule.waitUntil(5_000) { server.count("/v1/mcp/user-servers") == 1 }
        val body = sent("/v1/mcp/user-servers")
        assertTrue(body, "\"token\":\"fake-typed-key\"" in body && "secretId" !in body)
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
}

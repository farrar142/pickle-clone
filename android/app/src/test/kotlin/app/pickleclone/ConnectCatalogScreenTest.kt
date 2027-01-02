package app.pickleclone

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasProgressBarRangeInfo
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ConnectCatalogService
import app.pickleclone.protocol.ConnectFlow
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.ui.ACCESS_LOG
import app.pickleclone.ui.ConnectedApps
import app.pickleclone.ui.MyTab
import app.pickleclone.ui.NotificationSetting
import app.pickleclone.ui.PermissionUi
import app.pickleclone.ui.proactive.CatalogIcon
import app.pickleclone.ui.proactive.ConnectHub
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.LocalSayInChat
import app.pickleclone.ui.proactive.ProactiveUi
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI
import java.util.concurrent.CountDownLatch
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import okhttp3.mockwebserver.MockResponse
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * `connectCatalog` 를 켠 서버의 연결 화면과 「연결됨」(명세 25 §4·§6). 그림 파일은 폴더를 줄 때만 남긴다:
 * ./gradlew :app:testProdDebugUnitTest --tests '*ConnectCatalogScreenTest' -Ppickle.screenshotDir=<폴더> (android/ 기준)
 */
@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "+w412dp-h2400dp-mdpi")
class ConnectCatalogScreenTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    // HTTP 클라이언트가 만들어지기 전에 바꿔 두어야 앱이 연 모든 주소가 남는다.
    private val visited = CopyOnWriteArrayList<URI>()
    private val selector: ProxySelector? = ProxySelector.getDefault()

    init {
        ProxySelector.setDefault(object : ProxySelector() {
            override fun select(uri: URI): List<Proxy> {
                visited += uri
                return listOf(Proxy.NO_PROXY)
            }

            override fun connectFailed(uri: URI, address: SocketAddress, error: IOException) = Unit
        })
    }

    private val server = FakeServer()
    private val node = FakeVault(server)
    private val harness = Harness(server)
    private val vault = node.vault(harness)
    private val flow = ConnectFlow(harness.api, harness.sessions, harness.store, server.baseUrl) { "fixed-verifier" }
    private val events = MutableSharedFlow<ServerEvent.Proactive>(extraBufferCapacity = 4)
    private val proactive = ProactiveServer(harness.api, harness.sessions, events, flow)
    private val said = CopyOnWriteArrayList<String>()
    private val pictures = mutableMapOf<String, ByteArray>()
    private var editing by mutableStateOf<String?>(null)

    init {
        val vaultHandler = server.handler
        server.handler = { request ->
            pictures[request.path]?.let { MockResponse().setHeader("content-type", "image/png").setBody(Buffer().write(it)) } ?: vaultHandler?.invoke(request)
        }
    }

    @After
    fun down() {
        server.shutdown()
        ProxySelector.setDefault(selector)
    }

    private data class Service(
        val id: String,
        val category: String,
        val name: String,
        val tagline: String,
        val icon: Boolean = false,
        val linked: List<Pair<String, String>> = emptyList(),
        val builtin: String? = null,
        val connectable: String? = null,
        val provider: String? = "$name 주식회사",
        val domain: String? = "$id.example.com",
    ) {
        val json: String
            get() {
                val links = linked.joinToString(",") { (kind, id) -> """{"kind":"$kind","id":"$id"}""" }
                val hash = if (icon) "\"0123456789abcdef\"" else "null"
                fun quoted(value: String?) = value?.let { "\"$it\"" } ?: "null"
                return """{"id":"$id","category":"$category","name":"$name","tagline":"$tagline","icon":$hash,"provider":${quoted(provider)},"domain":${quoted(domain)},"builtin":${quoted(builtin)},"linked":[$links],"connectable":${quoted(connectable)}}"""
            }
    }

    private val rail = Service("rail", "travel", "예시철도", "기차표 예매")
    private val air = Service("air", "travel", "예시항공", "항공권 예매")
    private val stay = Service("stay", "travel", "예시숙소", "숙소 예약")
    private val rent = Service("rent", "travel", "예시렌터카", "차 빌리기")
    private val table = Service("table", "food", "예시식탁", "식당 예약")
    private val mail = Service("mail", "work", "예시우편", "메일 정리")
    private val sample = listOf(rail, air, stay, rent, table, mail)

    private fun catalog(services: List<Service>) =
        server.on("GET", "/v1/connect-catalog", """{"services":[${services.joinToString(",") { it.json }}]}""")

    private fun accounts(vararg ids: String) {
        val rows = ids.joinToString(",") { """{"id":"$it","provider":"google","accountEmail":"$it@example.com","mailOn":true,"calendarOn":true,"status":"connected"}""" }
        server.on("GET", "/v1/connections", """{"available":["google"],"connections":[$rows]}""")
    }

    private fun mcp(status: String = "connected") = server.on(
        "GET",
        "/v1/mcp/servers",
        """{"servers":[{"id":"op","name":"운영 위키","auth":"oauth","status":"none"},{"id":"mine","name":"내 서버","auth":"oauth","status":"$status","user":true,"host":"tools.example.com"}]}""",
    )

    private fun login(vararg ids: String, username: String = "sky@example.com", ciphertext: (String) -> String = { "c" }) {
        node.items = ids.joinToString(",", "[", "]") {
            """{"id":"$it","keyId":"k","kind":"login","site":"$it.example.com","username":"$username","record":{"v":1,"id":"r","user_id":"u","key_id":"k","custody":"c","kind":"vault_password","provider":"vault","nonce":"n","ct":"${ciphertext(it)}"}}"""
        }
    }

    private fun serve(services: List<Service> = sample) {
        server.on("GET", "/v1/features", """{"mcpUserServers":true,"connectRequests":true,"connectCatalog":true}""")
        catalog(services)
        accounts()
        mcp("none")
    }

    private fun show(content: @Composable () -> Unit = { ConnectedApps(vault, editing, pickleName = "콩이") { editing = it } }) = rule.setContent {
        PickleTheme {
            CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive), LocalSayInChat provides { text: String -> said += text; Unit }) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { content() }
            }
        }
    }

    private fun myTab() = show { MyTab({}, { emptyList() }, NotificationSetting(), "콩이", PermissionUi(), onTalk = {}, vault = vault, startPage = "ConnectedApps") }

    private fun await(text: String) = rule.waitUntilAtLeastOneExists(hasText(text), 5_000)

    private fun gone(text: String) = rule.waitUntilDoesNotExist(hasText(text), 5_000)

    private fun count(text: String) = rule.onAllNodes(hasText(text)).fetchSemanticsNodes().size

    private fun click(text: String) = rule.onNode(hasText(text)).performClick()

    private fun tap(tag: String) = rule.onNode(hasTestTag(tag)).performClick()

    private fun search(text: String) {
        rule.onNode(hasSetTextAction()).performTextClearance()
        rule.onNode(hasSetTextAction()).performTextInput(text)
    }

    private fun tagged(prefix: String) = SemanticsMatcher("testTag 가 $prefix 로 시작") { it.config.getOrNull(SemanticsProperties.TestTag)?.startsWith(prefix) == true }

    /** [tag] 줄 안의 요소 수. */
    private fun inside(tag: String, matcher: SemanticsMatcher) =
        rule.onAllNodes(matcher and hasAnyAncestor(hasTestTag(tag)), useUnmergedTree = true).fetchSemanticsNodes().size

    private fun summaryCounts(number: Int) = rule.waitUntil(5_000) { inside("connected-summary", hasText("$number")) == 1 }

    private fun marked(service: Service) = inside("service:${service.id}", hasText("연결됨")) == 1

    private fun texts(): List<String> = rule.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.Text), useUnmergedTree = true)
        .fetchSemanticsNodes().flatMap { node -> node.config[SemanticsProperties.Text].map { it.text } }

    private fun top(text: String) = rule.onNode(hasText(text)).fetchSemanticsNode().boundsInRoot.top

    private fun searchTop() = rule.onNode(hasSetTextAction()).fetchSemanticsNode().boundsInRoot.top

    /** 검색 칸·보호 칸·연결된 앱 구획의 자리. */
    private fun above() = listOf(searchTop(), top("암호화로 보호 중이에요"), top("연결된 앱 및 서비스"))

    private fun shoot(name: String) {
        rule.waitForIdle()
        val dir = System.getProperty("pickle.screenshotDir").orEmpty()
        if (dir.isEmpty()) return
        val view = rule.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(dir).mkdirs()
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun picture(): ByteArray {
        val bitmap = Bitmap.createBitmap(48, 48, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.rgb(40, 110, 200)) }
        return ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    }

    private fun iconRequests() = server.requests.mapNotNull { it.path }.filter { it.endsWith("/icon") }

    @Test
    fun 보호_칸은_검색_바로_아래_하나이고_누르면_접근_기록이다() {
        serve()
        show()
        await("예시철도")
        await("연결한 서비스가 없어요")
        assertEquals(1, count("암호화로 보호 중이에요"))
        assertEquals(1, count("비밀번호는 나만의 키로 암호화해 보관해요"))
        assertEquals(0, count("지금 암호화로 보호하고 있어요"))
        val order = listOf(searchTop(), top("암호화로 보호 중이에요"), top("전체"), top("연결된 앱 및 서비스"), top("연결한 서비스가 없어요"), top("예시철도"))
        assertEquals(order.sorted(), order)
        assertTrue(top("찾는 서비스가 없으신가요?") > top("예시우편"))
        await("여기에 없는 서비스도 브라우저로 이용할 수 있는 서비스라면 콩이가 연결할 수 있어요.")
        click("연결 추가")
        assertEquals(listOf("내가 쓰는 서비스를 연결하고 싶어."), said.toList())
        shoot("catalog-top")
        click("암호화로 보호 중이에요")
        assertEquals(ACCESS_LOG, editing)
    }

    @Test
    fun 전체_보기와_거르기_단추는_같은_화면이고_위쪽은_그대로다() {
        serve()
        accounts("c1")
        show()
        await("예시철도")
        await("운영 위키")
        summaryCounts(1)
        assertEquals(0, count("예시렌터카"))
        assertEquals(1, count("전체 보기"))
        // 서비스가 없는 갈래는 단추가 없다.
        rule.onNode(hasTestTag("category:finance")).assertDoesNotExist()
        val above = above()

        tap("see-all:travel")
        await("예시렌터카")
        gone("예시식탁")
        val bySeeAll = texts()
        assertEquals(above, above())
        assertEquals(0, count("전체 보기"))
        shoot("catalog-filtered")

        tap("category:all")
        await("예시식탁")
        assertEquals(0, count("예시렌터카"))
        tap("category:travel")
        await("예시렌터카")
        gone("예시식탁")
        assertEquals(bySeeAll, texts())
    }

    @Test
    fun 접근이_꺼지면_저장한_로그인만_있어도_안내와_켜기가_한_번_보이고_누르면_사라진다() {
        runBlocking { assertNull(vault.createKey()) }
        node.off()
        login("rail")
        serve()
        show()
        await("카드·연결 접근 켜기")
        summaryCounts(1)
        assertEquals(1, count("카드·연결 접근이 꺼져 있어요"))
        assertEquals(1, count("카드·연결 접근 켜기"))
        assertTrue(top("카드·연결 접근이 꺼져 있어요") > top("암호화로 보호 중이에요"))
        assertTrue(top("카드·연결 접근이 꺼져 있어요") < top("연결된 앱 및 서비스"))
        click("카드·연결 접근 켜기")
        gone("카드·연결 접근이 꺼져 있어요")
    }

    @Test
    fun 연결이_여섯이면_아이콘_다섯과_개수_6() {
        serve()
        accounts("c1", "c2", "c3", "c4", "c5", "c6")
        show()
        summaryCounts(6)
        assertEquals(5, inside("connected-summary", tagged("catalog-")))
    }

    @Test
    fun 한_연결이_두_서비스의_짝이면_두_줄에_연결됨이고_개수는_하나다() {
        login("pass")
        serve(listOf(rail.copy(linked = listOf("login" to "pass")), table.copy(linked = listOf("login" to "pass")), mail))
        show()
        await("예시철도")
        summaryCounts(1)
        rule.waitUntil(5_000) { marked(rail) && marked(table) }
        assertTrue(!marked(mail))
        tap("service:rail")
        assertEquals("site:pass:rail", editing)
    }

    @Test
    fun 짝이_하나면_그_화면이고_끊으면_개수와_표시가_바뀐다() {
        serve(listOf(rail.copy(linked = listOf("account" to "c1")), table))
        accounts("c1")
        mcp()
        show()
        await("예시철도")
        summaryCounts(2)
        rule.waitUntil(5_000) { marked(rail) }
        tap("service:rail")
        assertEquals("account:c1", editing)
        await("c1@example.com")
        assertEquals(0, count("내 서버"))
        shoot("catalog-account")

        server.on("DELETE", "/v1/connections/c1", "{}")
        click("연결 끊기")
        await("c1@example.com 연결을 끊을까요?")
        accounts()
        catalog(listOf(rail, table))
        rule.onAllNodes(hasText("연결 끊기"))[1].performClick()
        rule.waitUntil(5_000) { editing == null }
        summaryCounts(1)
        rule.waitUntil(5_000) { !marked(rail) }
    }

    @Test
    fun 짝이_둘이면_그것만_담은_연결됨이고_뒤로는_한_칸씩이다() {
        login("pass", "other")
        serve(listOf(rail.copy(linked = listOf("account" to "c1", "login" to "pass")), table.copy(linked = listOf("mcp" to "mine"))))
        accounts("c1")
        mcp()
        myTab()
        await("예시철도")
        summaryCounts(4)
        tap("service:rail")
        await("pass.example.com")
        await("c1@example.com")
        assertEquals(0, count("other.example.com"))
        assertEquals(0, count("tools.example.com"))
        assertEquals(1, count("연결됨"))
        rule.onNode(hasContentDescription("닫기")).assertExists()
        click("c1@example.com")
        await("연결 끊기")
        assertEquals(1, count("구글"))
        back()
        await("pass.example.com")
        back()
        await("암호화로 보호 중이에요")
    }

    private fun back() = rule.runOnUiThread { rule.activity.onBackPressedDispatcher.onBackPressed() }

    @Test
    fun 연결됨은_계정_MCP_로그인_순서이고_닫기는_연결_화면_앞으로_간다() {
        login("pass")
        serve(listOf(rail.copy(icon = true, linked = listOf("login" to "pass"))))
        pictures["/v1/connect-catalog/rail/icon"] = picture()
        accounts("c1")
        mcp("reconnect")
        myTab()
        summaryCounts(3)
        tap("connected-summary")
        await("pass.example.com")
        val order = listOf("c1@example.com", "tools.example.com · 다시 연결 필요", "pass.example.com").map { top(it) }
        assertEquals(order.sorted(), order)
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("catalog-image:rail"), useUnmergedTree = true).fetchSemanticsNodes().size == 1 }
        shoot("catalog-linked")
        click("내 서버")
        await("tools.example.com\n다시 연결해 주세요")
        shoot("catalog-mcp")
        rule.onNode(hasContentDescription("닫기")).performClick()
        rule.waitUntilDoesNotExist(hasSetTextAction(), 5_000)
    }

    @Test
    fun 돌아오면_검색어가_남는다() {
        serve(listOf(rail.copy(linked = listOf("account" to "c1")), table))
        accounts("c1")
        myTab()
        await("예시철도")
        search("철도")
        rule.waitUntil(5_000) { marked(rail) }
        tap("service:rail")
        await("c1@example.com")
        back()
        rule.onNode(hasSetTextAction() and hasText("철도")).assertExists()
    }

    @Test
    fun 검색은_이름_설명_제공자_도메인으로_찾고_어디에도_없을_때만_부탁한다() {
        login("pass")
        serve()
        mcp()
        show()
        await("예시철도")
        search("예매")
        await("예시항공")
        assertEquals(1, count("예시철도"))
        rule.onNode(hasTestTag("category:all")).assertDoesNotExist()
        // 넷째 서비스도 검색에는 나온다.
        search("rent.example")
        await("예시렌터카")
        search("식탁 주식회사")
        await("예시식탁")
        search("pass.example")
        await("pass.example.com")
        assertEquals(0, count("「pass.example」 연결 부탁하기"))
        search("운영")
        await("운영 위키")
        assertEquals(0, count("운영 연결 추가"))
        search("없는곳")
        await("없는곳 연결 추가")
        await("「없는곳」 연결 부탁하기")
    }

    @Test
    fun 운영자_서버와_직접_연결한_서버가_다른_서비스에_보인다() {
        serve()
        mcp()
        show()
        await("다른 서비스")
        await("운영 위키")
        assertEquals(1, count("내 서버"))
    }

    @Test
    fun 목록을_못_받아도_나머지가_보이고_다시_시도로_나온다() {
        serve()
        server.on("GET", "/v1/connect-catalog", "{}", 500)
        accounts("c1")
        mcp()
        show()
        await("서비스 목록을 불러오지 못했어요")
        await("다른 서비스")
        summaryCounts(2)
        assertEquals(1, count("암호화로 보호 중이에요"))
        catalog(sample)
        click("다시 시도")
        await("예시철도")
        gone("서비스 목록을 불러오지 못했어요")
    }

    @Test
    fun 그림이_하나도_없으면_받지_않고_글자_원이다() {
        serve()
        show()
        await("예시철도")
        rule.onAllNodes(tagged("catalog-letter:"), useUnmergedTree = true).assertCountEquals(5)
        assertEquals(emptyList<String>(), iconRequests())
    }

    @Test
    fun 그림은_있는_줄만_피클_서버에서_받는다() {
        serve(listOf(rail.copy(icon = true), air, table))
        pictures["/v1/connect-catalog/rail/icon"] = picture()
        show()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("catalog-image:rail"), useUnmergedTree = true).fetchSemanticsNodes().size == 1 }
        rule.onAllNodes(tagged("catalog-letter:"), useUnmergedTree = true).assertCountEquals(2)
        assertEquals(listOf("/v1/connect-catalog/rail/icon"), iconRequests())
        shoot("catalog-one-icon")
        // 서비스의 도메인 같은 바깥 주소는 열지 않는다.
        assertEquals(setOf(URI(server.baseUrl).host), visited.map { it.host }.toSet())
    }

    @Test
    fun 그림_요청이_404_면_글자_원이다() {
        serve(listOf(rail.copy(icon = true)))
        show()
        rule.waitUntil(5_000) { iconRequests().isNotEmpty() }
        rule.waitForIdle()
        rule.onNode(hasTestTag("catalog-letter:예시철도"), useUnmergedTree = true).assertExists()
        rule.onNode(hasTestTag("catalog-image:rail"), useUnmergedTree = true).assertDoesNotExist()
        shoot("catalog-icon-missing")
    }

    private fun features(userServers: Boolean = true, requests: Boolean = true) =
        server.on("GET", "/v1/features", """{"mcpUserServers":$userServers,"connectRequests":$requests,"connectCatalog":true}""")

    private fun detail(id: String = "rail", status: Int = 200) = server.on(
        "GET",
        "/v1/connect-catalog/$id",
        """{"intro":"기차표를 찾고 예매해요.","examples":[
            {"user":"내일 아침 표 있어?","doing":"시간표를 보는 중","answer":"아침 표가 두 장 남았어요."},
            {"user":"금요일 저녁 표 잡아 줘","doing":"좌석을 고르는 중","answer":"창가 자리로 잡았어요."},
            {"user":"지난 예매 보여 줘","doing":"예매 내역을 읽는 중","answer":"지난달에 한 번 타셨어요."}],
            "abilities":[{"title":"기차표 찾기","say":"내일 가는 표 찾아 줘"},{"title":"예매 확인","say":"내 예매 보여 줘"}]}""",
        status,
    )

    private fun servers() = server.on(
        "GET",
        "/v1/mcp/servers",
        """{"servers":[{"id":"op","name":"운영 위키","auth":"oauth","status":"none"},{"id":"key","name":"키 서버","auth":"token","status":"none"}]}""",
    )

    /** [service] 줄을 눌러 소개 화면을 연다. */
    private fun intro(service: Service = rail) {
        await(service.name)
        tap("service:${service.id}")
        rule.waitUntilAtLeastOneExists(hasText("안전하게 지키는 방법"), 5_000)
    }

    private val connectButton = hasTestTag("intro-connect")

    /** 누를 수 있게 된 「연결」을 누른다. */
    private fun connect() {
        rule.waitUntilAtLeastOneExists(connectButton and isEnabled(), 5_000)
        rule.onNode(connectButton).performClick()
    }

    /** 소개 화면의 「연결」로 구글의 「연결 전 안내」까지 간다. */
    private fun consent(service: Service) {
        runBlocking { assertNull(vault.createKey()) }
        serve(listOf(service))
        detail(service.id)
        server.on("POST", "/v1/connections/google/start", """{"url":"https://accounts.example.com/consent"}""")
        show()
        intro(service)
        connect()
        await("동의하고 연결")
    }

    private fun changed(type: String) = rule.runOnIdle { events.tryEmit(ServerEvent.Proactive(1, type, JsonObject(emptyMap()))) }

    /** [type] 사건으로 목록을 다시 물은 뒤에도 소개 화면이다. */
    private fun changesNothing(type: String) {
        val asked = server.count("/v1/connect-catalog")
        changed(type)
        rule.waitUntil(5_000) { server.count("/v1/connect-catalog") > asked }
        rule.waitForIdle()
        assertEquals("intro:mail", editing)
        rule.onNode(connectButton).assertExists()
    }

    private fun tag(tag: String) = rule.onAllNodes(hasTestTag(tag), useUnmergedTree = true).fetchSemanticsNodes().size

    @Test
    fun 짝이_없는_줄은_소개_화면을_열고_예시_셋이_바뀌며_할_일은_눌리지_않는다() {
        serve(listOf(rail.copy(icon = true), table))
        pictures["/v1/connect-catalog/rail/icon"] = picture()
        detail()
        show()
        intro()
        assertEquals("intro:rail", editing)
        await("예시철도 주식회사 제공")
        await("기차표를 찾고 예매해요.")
        rule.waitUntil(5_000) { tag("catalog-image:rail") == 1 }
        for (text in listOf("내일 아침 표 있어?", "시간표를 보는 중", "아침 표가 두 장 남았어요.", "예시 1", "예시 2", "예시 3")) assertEquals(text, 1, count(text))
        tap("example:1")
        await("창가 자리로 잡았어요.")
        assertEquals(0, count("아침 표가 두 장 남았어요."))
        tap("example:2")
        await("지난달에 한 번 타셨어요.")
        assertEquals(0, count("창가 자리로 잡았어요."))

        await("할 수 있는 일")
        rule.onNode(hasText("기차표 찾기")).assertHasNoClickAction()
        rule.onNode(hasText("“내 예매 보여 줘”")).assertHasNoClickAction()
        val safety = listOf(
            "로그인 정보는 보안 카드로만 받고 비밀번호는 내 키로 암호화해요",
            "연결할 때 허락한 권한 안에서만 써요",
            "구매와 해지는 권한 설정에 맞춰 먼저 확인해요",
        )
        for (line in safety) assertEquals(line, 1, count(line))
        assertTrue(texts().none { "항상" in it })
        val order = listOf("예시철도 주식회사 제공", "기차표를 찾고 예매해요.", "예시 1", "할 수 있는 일", "안전하게 지키는 방법", "연결").map { top(it) }
        assertEquals(order.sorted(), order)
        shoot("intro")
    }

    @Test
    fun 제공자가_없으면_도메인이고_둘_다_없으면_이름만이며_그림이_없으면_글자_원이다() {
        serve(listOf(table.copy(provider = null), mail.copy(provider = null, domain = null)))
        detail("table")
        detail("mail")
        show()
        intro(table)
        assertEquals(1, count("table.example.com"))
        rule.onNode(hasTestTag("intro-by")).assertTextEquals("table.example.com")
        assertEquals(1, tag("catalog-letter:예시식탁"))
        editing = "intro:mail"
        await("예시우편")
        rule.waitUntilDoesNotExist(hasTestTag("intro-by"), 5_000)
    }

    @Test
    fun 소개를_못_받으면_이름과_제공자는_두고_다시_시도다() {
        serve()
        detail(status = 500)
        show()
        intro()
        await("서비스 소개를 불러오지 못했어요")
        assertEquals(1, count("예시철도"))
        assertEquals(1, count("예시철도 주식회사 제공"))
        shoot("intro-failed")
        detail()
        click("다시 시도")
        await("기차표를 찾고 예매해요.")
        gone("서비스 소개를 불러오지 못했어요")
    }

    @Test
    fun 소개에서_뒤로는_거르기와_검색어를_두고_닫기는_연결_화면_앞이다() {
        serve()
        detail()
        myTab()
        await("예시철도")
        tap("category:travel")
        await("예시렌터카")
        intro()
        rule.onNode(hasContentDescription("닫기")).assertExists()
        back()
        await("예시렌터카")
        assertEquals(0, count("예시식탁"))
        search("철도")
        intro()
        back()
        rule.waitUntilAtLeastOneExists(hasSetTextAction() and hasText("철도"), 5_000)
        intro()
        rule.onNode(hasContentDescription("닫기")).performClick()
        rule.waitUntilDoesNotExist(hasTestTag("intro-connect"), 5_000)
        rule.onNode(hasSetTextAction()).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "+h600dp")
    fun 소개에서_뒤로_오면_보던_자리다() {
        serve()
        detail("table")
        myTab()
        await("예시철도")
        rule.onNode(hasScrollToNodeAction()).performScrollToNode(hasTestTag("service:table"))
        rule.onNode(hasSetTextAction()).assertDoesNotExist()
        val before = rule.onNode(hasTestTag("service:table")).fetchSemanticsNode().boundsInRoot.top
        tap("service:table")
        await("안전하게 지키는 방법")
        back()
        rule.waitUntilAtLeastOneExists(hasTestTag("service:table"), 5_000)
        assertEquals(before, rule.onNode(hasTestTag("service:table")).fetchSemanticsNode().boundsInRoot.top, 1f)
    }

    @Test
    fun 기본_연결이_있는_줄의_연결은_그_연결_화면이고_채팅에_말하지_않는다() {
        serve(listOf(mail.copy(builtin = "google", connectable = "op")))
        servers()
        detail("mail")
        show()
        intro(mail)
        connect()
        assertEquals("intro:mail\nconnect:google:", editing)
        await("동의하고 연결")
        assertEquals(emptyList<String>(), said.toList())
    }

    @Test
    fun 기본_연결에_성공하고_돌아오면_소개_화면을_닫고_줄이_연결됨이다() {
        val service = mail.copy(builtin = "google")
        consent(service)
        rule.onNodeWithText("동의하고 연결").performClick()
        // 동의 화면을 열면 소개 화면으로 돌아온다. 짝은 브라우저에서 허락한 뒤에 생긴다.
        rule.waitUntil(5_000) { editing == "intro:mail" }
        catalog(listOf(service.copy(linked = listOf("account" to "c1"))))
        accounts("c1")
        changed("connection.updated")
        rule.waitUntil(5_000) { editing == null }
        rule.waitUntil(5_000) { marked(mail) }
    }

    @Test
    fun 취소하거나_실패하거나_목록을_못_받으면_소개_화면이_남는다() {
        consent(mail.copy(builtin = "google"))
        // 브라우저에서 취소하고 돌아온다.
        rule.onNodeWithText("동의하고 연결").performClick()
        rule.waitUntil(5_000) { editing == "intro:mail" }
        rule.waitUntilAtLeastOneExists(connectButton and isEnabled(), 5_000)
        changesNothing("connection.failed")
        server.on("GET", "/v1/connect-catalog", "{}", 500)
        changesNothing("connection.updated")
    }

    @Test
    fun 운영자_서버가_있으면_직접_연결이_꺼져도_그_서버의_로그인_창을_연다() {
        runBlocking { assertNull(vault.createKey()) }
        serve(listOf(rail.copy(connectable = "op")))
        features(userServers = false)
        servers()
        detail()
        server.on("POST", "/v1/mcp/op/connect", """{"url":"https://login.example.com/consent"}""")
        show()
        intro()
        connect()
        var opened: String? = null
        rule.waitUntil(5_000) {
            opened = opened ?: shadowOf(rule.activity).nextStartedActivity?.dataString
            opened != null
        }
        assertEquals("https://login.example.com/consent", opened)
        assertEquals(emptyList<String>(), said.toList())
    }

    @Test
    fun 키를_받는_운영자_서버는_키_칸을_펴고_연결한다() {
        runBlocking { assertNull(vault.createKey()) }
        serve(listOf(rail.copy(connectable = "key"), table))
        servers()
        detail()
        server.on("POST", "/v1/mcp/key/connect", "{}")
        show()
        await("예시식탁")
        tap("category:travel")
        gone("예시식탁")
        intro()
        connect()
        rule.onNode(hasContentDescription("액세스 토큰")).performTextInput("secret-token")
        shoot("intro-token")
        catalog(listOf(rail.copy(linked = listOf("mcp" to "key")), table))
        rule.onNode(hasText("연결") and isEnabled()).performClick()
        // 짝이 생기면 소개 화면만 닫힌다. 거르기는 뒤로 갈 때처럼 남는다.
        rule.waitUntil(5_000) { editing == null }
        rule.waitUntil(5_000) { marked(rail) }
        assertEquals(0, count("예시식탁"))
        assertEquals(1, server.count("/v1/mcp/key/connect"))
        assertEquals(emptyList<String>(), said.toList())
    }

    @Test
    fun 다른_길이_없으면_채팅으로_가서_파일의_이름_그대로_한_번_보낸다() {
        val bus = Service("bus", "travel", "예시 고속버스 2", "버스표 예매", builtin = "microsoft")
        // 서버가 그 기본 연결을 주지 않고, 운영자 서버 목록에도 없으면 다음 길이다.
        serve(listOf(bus.copy(connectable = "gone")))
        detail("bus")
        show()
        intro(bus)
        connect()
        rule.waitUntil(5_000) { said.isNotEmpty() }
        rule.onNode(connectButton).performClick()
        rule.waitForIdle()
        assertEquals(listOf("예시 고속버스 2 연결해 줘"), said.toList())
        assertEquals("intro:bus", editing)
    }

    @Test
    fun 말할_수도_없으면_연결_단추_대신_연결_부탁하기다() {
        serve()
        features(userServers = false)
        detail()
        server.on("POST", "/v1/connection-requests", "{}")
        show()
        intro()
        await("「예시철도」 연결 부탁하기")
        rule.onNode(connectButton).assertDoesNotExist()
        shoot("intro-request")
        click("「예시철도」 연결 부탁하기")
        rule.waitUntilDoesNotExist(hasText("「예시철도」 연결 부탁하기"), 5_000)
        assertTrue(server.requests.any { it.method == "POST" && "예시철도" in it.body.clone().readUtf8() })
    }

    @Test
    fun 부탁도_꺼져_있으면_단추가_없다() {
        serve()
        features(userServers = false, requests = false)
        detail()
        show()
        intro()
        rule.waitUntilDoesNotExist(connectButton, 5_000)
        rule.waitUntilDoesNotExist(hasText("「예시철도」 연결 부탁하기"), 5_000)
        assertEquals(0, count("연결"))
    }

    /** 채팅에 말하는 길만 남긴 소개 화면에서 「연결」을 눌러 보낸 말. */
    private fun sends(expected: String) {
        serve()
        detail()
        show()
        await("예시철도")
        tap("service:rail")
        connect()
        rule.waitUntil(5_000) { said.isNotEmpty() }
        assertEquals(listOf(expected), said.toList())
    }

    @Test
    @Config(qualifiers = "+ko-rKR")
    fun 보내는_말_한국어() = sends("예시철도 연결해 줘")

    @Test
    @Config(qualifiers = "+en-rUS")
    fun 보내는_말_영어() = sends("Please connect \"예시철도\"")

    @Test
    @Config(qualifiers = "+ja-rJP")
    fun 보내는_말_일본어() = sends("「예시철도」を連携して")

    @Test
    @Config(qualifiers = "+zh-rTW")
    fun 보내는_말_번체() = sends("請幫我連結「예시철도」")

    @Test
    @Config(qualifiers = "+tr-rTR")
    fun 보내는_말_터키어() = sends("\"예시철도\" hizmetini bağla")

    /** [path] 의 답은 [gate] 가 열릴 때까지 가지 않는다. */
    private fun hold(path: String, gate: CountDownLatch) {
        val before = server.handler
        server.handler = { request ->
            if (request.path == path) gate.await(5, TimeUnit.SECONDS)
            before?.invoke(request)
        }
    }

    private val unloaded = "불러오지 못했어요"
    private val nothing = "연결한 서비스가 없어요"

    private val progress = hasProgressBarRangeInfo(ProgressBarRangeInfo.Indeterminate)

    private fun noChat() {
        rule.onNode(connectButton).assertDoesNotExist()
        assertEquals(0, count("「예시우편」 연결 부탁하기"))
        assertEquals(0, count("「예시철도」 연결 부탁하기"))
        assertEquals(emptyList<String>(), said.toList())
    }

    @Test
    fun 기본_연결_목록을_못_받으면_채팅에_말하지_않고_다시_시도로_그_연결이_열린다() {
        serve(listOf(mail.copy(builtin = "google")))
        server.on("GET", "/v1/connections", "{}", 500)
        detail("mail")
        show()
        intro(mail)
        await(unloaded)
        noChat()
        accounts()
        click("다시 시도")
        connect()
        assertEquals("intro:mail\nconnect:google:", editing)
        assertEquals(emptyList<String>(), said.toList())
    }

    @Test
    fun 운영자_서버_목록을_못_받으면_채팅에_말하지_않고_다시_시도로_그_서버를_연결한다() {
        runBlocking { assertNull(vault.createKey()) }
        serve(listOf(rail.copy(connectable = "key")))
        server.on("GET", "/v1/mcp/servers", "{}", 500)
        detail()
        show()
        intro()
        await(unloaded)
        noChat()
        servers()
        click("다시 시도")
        connect()
        rule.waitUntilAtLeastOneExists(hasContentDescription("액세스 토큰"), 5_000)
        assertEquals(emptyList<String>(), said.toList())
    }

    @Test
    fun 계정을_못_받으면_비었다고_하지_않고_다시_시도로_나온다() {
        serve()
        server.on("GET", "/v1/connections", "{}", 500)
        val hub = ConnectHub(proactive, vault, true)
        show { ConnectedApps(vault, editing, hub = hub, pickleName = "콩이") { editing = it } }
        rule.waitUntil(5_000) { hub.settled }
        rule.waitForIdle()
        assertEquals(0, count(nothing))
        await(unloaded)
        // 못 받은 목록이 있으면 검색에서 「어디에도 없다」고 하지 않는다.
        search("없는곳")
        rule.waitForIdle()
        assertEquals(0, count("없는곳 연결 추가"))
        rule.onNode(hasSetTextAction()).performTextClearance()

        tap("connected-summary")
        assertEquals("linked:", editing)
        await(unloaded)
        assertEquals(0, count(nothing))
        accounts("c1")
        click("다시 시도")
        await("c1@example.com")
        gone(unloaded)
    }

    @Test
    fun 계정이_늦게_오는_동안에는_비었다고_하지_않는다() {
        serve()
        val gate = CountDownLatch(1)
        hold("/v1/connections", gate)
        val hub = ConnectHub(proactive, vault, true)
        show { ConnectedApps(vault, editing, hub = hub, pickleName = "콩이") { editing = it } }
        rule.waitUntil(5_000) { hub.mcp != null && hub.logins != null }
        rule.waitForIdle()
        assertEquals(0, count(nothing))
        rule.runOnIdle { editing = "linked:" }
        rule.waitUntilAtLeastOneExists(progress, 5_000)
        assertEquals(0, count(nothing))
        gate.countDown()
        await(nothing)
        rule.runOnIdle { editing = null }
        await(nothing)
    }

    @Test
    fun 계정을_못_받은_채_연결됨_줄을_누르면_진행_표시_뒤_오류와_다시_시도다() {
        serve(listOf(rail.copy(linked = listOf("account" to "c1"))))
        server.on("GET", "/v1/connections", "{}", 500)
        val gate = CountDownLatch(1)
        hold("/v1/connections", gate)
        show()
        await("예시철도")
        tap("service:rail")
        rule.waitUntilAtLeastOneExists(progress, 5_000)
        gate.countDown()
        await(unloaded)
        accounts("c1")
        click("다시 시도")
        await("c1@example.com")
    }

    @Test
    fun MCP_서버를_못_받은_채_연결됨_줄을_누르면_진행_표시_뒤_오류와_다시_시도다() {
        serve(listOf(rail.copy(linked = listOf("mcp" to "mine"))))
        server.on("GET", "/v1/mcp/servers", "{}", 500)
        val gate = CountDownLatch(1)
        hold("/v1/mcp/servers", gate)
        show()
        await("예시철도")
        tap("service:rail")
        rule.waitUntilAtLeastOneExists(progress, 5_000)
        gate.countDown()
        await(unloaded)
        mcp()
        click("다시 시도")
        await("끊기")
        rule.waitUntilAtLeastOneExists(hasText("tools.example.com", substring = true), 5_000)
    }

    private val many = (1..30).map { "a%02d".format(it) }.toTypedArray()

    /** 「연결됨」에서 아래쪽 줄을 열고 뒤로 오면 그 줄이 같은 자리다. */
    private fun keepsPlace() {
        val row = "a25@example.com"
        await("a01@example.com")
        rule.onNode(hasScrollToNodeAction()).performScrollToNode(hasText(row))
        val before = top(row)
        click(row)
        await("연결 끊기")
        back()
        gone("연결 끊기")
        await(row)
        assertEquals(before, top(row), 1f)
    }

    @Test
    @Config(qualifiers = "+h600dp")
    fun 연결_화면에서_연_연결됨은_뒤로_오면_보던_자리다() {
        serve()
        accounts(*many)
        myTab()
        summaryCounts(30)
        tap("connected-summary")
        keepsPlace()
    }

    @Test
    @Config(qualifiers = "+h600dp")
    fun 나의_피클에서_연_연결됨은_뒤로_오면_보던_자리다() {
        serve()
        accounts(*many)
        myList()
        block(30)
        tap("my-connected-icons")
        keepsPlace()
    }

    @Test
    @Config(qualifiers = "+h600dp")
    fun 서비스의_짝만_담은_연결됨은_뒤로_오면_보던_자리다() {
        serve(listOf(rail.copy(linked = many.map { "account" to it })))
        accounts(*many)
        myTab()
        await("예시철도")
        rule.waitUntil(5_000) { marked(rail) }
        tap("service:rail")
        keepsPlace()
    }

    /** [serviceId] 의 그림 요청이 갔다. 화면과 맞추어야 효과에서 시작한 요청이 나간다. */
    private fun asked(serviceId: String) = rule.waitUntil(5_000) {
        rule.waitForIdle()
        "/v1/connect-catalog/$serviceId/icon" in iconRequests()
    }

    @Test
    fun 칸이_다른_서비스로_바뀌면_새_그림을_받기_전과_못_받았을_때_글자_원이다() {
        serve()
        pictures["/v1/connect-catalog/rail/icon"] = picture()
        val gate = CountDownLatch(1)
        hold("/v1/connect-catalog/air/icon", gate)
        val hub = ConnectHub(proactive, vault, true)
        fun service(id: String, name: String) = ConnectCatalogService(id, "travel", name, "", icon = "0123456789abcdef")
        var shown by mutableStateOf(service("rail", "예시철도"))
        show { CatalogIcon(hub, shown, shown.name) }
        rule.waitUntil(5_000) { tag("catalog-image:rail") == 1 }
        // 새 그림을 받는 동안.
        rule.runOnIdle { shown = service("air", "예시항공") }
        asked("air")
        rule.waitForIdle()
        assertEquals(0, tag("catalog-image:air"))
        assertEquals(1, tag("catalog-letter:예시항공"))
        gate.countDown()
        // 받지 못했을 때: 그림이 있던 칸이 404 인 서비스로 바뀐다.
        rule.runOnIdle { shown = service("rail", "예시철도") }
        rule.waitUntil(5_000) { tag("catalog-image:rail") == 1 }
        rule.runOnIdle { shown = service("stay", "예시숙소") }
        asked("stay")
        rule.waitForIdle()
        assertEquals(0, tag("catalog-image:stay"))
        assertEquals(1, tag("catalog-letter:예시숙소"))
    }

    @Test
    fun 같은_프레임에서_연결을_두_번_눌러도_말은_한_번이다() {
        serve()
        detail()
        show()
        intro()
        rule.waitUntilAtLeastOneExists(connectButton and isEnabled(), 5_000)
        // 다시 그리기 전에 두 번 누른다: 누름 동작을 한 번에 두 번 부른다.
        val press = rule.onNode(connectButton).fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        rule.runOnUiThread {
            press()
            press()
        }
        rule.waitForIdle()
        assertEquals(listOf("예시철도 연결해 줘"), said.toList())
    }

    private val dots = "••••••••"

    private fun site() = await("연결 옵션")

    private fun close() = rule.onNode(hasContentDescription("닫기")).performClick()

    /** 화면의 글과 접근성 값 전부. */
    private fun semantics() = rule.onAllNodes(SemanticsMatcher("모든 요소") { true }, useUnmergedTree = true)
        .fetchSemanticsNodes().joinToString("\n") { node -> node.config.joinToString { "${it.key.name}=${it.value}" } }

    @Test
    fun 서비스_줄로_들어온_연결된_사이트는_그_이름이고_이메일과_비밀번호_점이다() {
        login("pass")
        serve(listOf(rail.copy(linked = listOf("login" to "pass")), table))
        myTab()
        await("예시식탁")
        rule.waitUntil(5_000) { marked(rail) }
        tap("service:rail")
        site()
        val order = listOf("연결 옵션", "연결됨", "로그인", "이메일", "비밀번호", "비밀번호는 내 키로 암호화돼요.").map { top(it) }
        assertEquals(order.sorted(), order)
        assertEquals(1, count("예시철도"))
        assertEquals(0, count("pass.example.com"))
        assertEquals(1, count("sky@example.com"))
        assertEquals(0, count("사용자 이름"))
        assertEquals(1, count(dots))
        rule.onNode(hasContentDescription("닫기")).assertExists()
        shoot("connected-site")
        click("연결 옵션")
        await("연결 끊기")
        shoot("connected-site-options")
    }

    @Test
    fun 아이디에_골뱅이가_없으면_사용자_이름이다() {
        login("pass", username = "sky-fan")
        serve(listOf(rail.copy(linked = listOf("login" to "pass"))))
        show()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("service:rail")).fetchSemanticsNodes().isNotEmpty() && marked(rail) }
        tap("service:rail")
        site()
        assertEquals(1, count("사용자 이름"))
        assertEquals(1, count("sky-fan"))
        assertEquals(0, count("이메일"))
    }

    @Test
    fun 사이트_이름은_짝인_줄이_하나면_그_이름이고_없거나_여럿이면_site_다() {
        login("one", "none", "many", "food1", "food2")
        serve(
            listOf(
                rail.copy(linked = listOf("login" to "one")),
                air.copy(linked = listOf("login" to "many")),
                stay.copy(linked = listOf("login" to "many")),
                table.copy(linked = listOf("login" to "food1", "login" to "food2", "login" to "many")),
            ),
        )
        myTab()
        summaryCounts(5)
        tap("connected-summary")
        fun opened(row: String, title: String) {
            await(row)
            click(row)
            site()
            assertEquals(row, 1, count(title))
            back()
            gone("연결 옵션")
        }
        opened("one.example.com", "예시철도")
        opened("none.example.com", "none.example.com")
        opened("many.example.com", "many.example.com")
        // 서비스 줄에서 짝만 담은 「연결됨」을 거치면 그 줄의 이름이다.
        back()
        await("예시식탁")
        tap("service:table")
        await("food2.example.com")
        opened("many.example.com", "예시식탁")
    }

    @Test
    fun 비밀번호_점은_길이와_상관없이_같고_값은_화면과_접근성_글에_없다() {
        runBlocking { assertNull(vault.createKey()) }
        login("short", "long", ciphertext = { if (it == "long") "c".repeat(200) else "c" })
        serve(listOf(rail.copy(linked = listOf("login" to "short")), table.copy(linked = listOf("login" to "long"))))
        myTab()
        await("예시철도")
        rule.waitUntil(5_000) { marked(rail) && marked(table) }
        for (service in listOf(rail, table)) {
            tap("service:${service.id}")
            site()
            assertEquals(1, count(dots))
            assertTrue("cccc" !in semantics())
            back()
            gone("연결 옵션")
        }

        tap("service:rail")
        site()
        click("비밀번호")
        await("저장")
        val secret = "made-up-secret-value-for-test"
        rule.onNode(hasSetTextAction() and hasContentDescription("비밀번호")).performTextInput(secret)
        click("저장")
        site()
        assertEquals(1, count(dots))
        assertTrue(secret !in semantics())
    }

    @Test
    fun 연결_옵션의_연결_끊기는_확인_뒤_지우고_취소하면_그대로다() {
        login("pass")
        serve(listOf(rail.copy(linked = listOf("login" to "pass")), table))
        accounts("c1")
        show()
        await("예시철도")
        summaryCounts(2)
        rule.waitUntil(5_000) { marked(rail) }
        tap("service:rail")
        site()
        click("이메일")
        assertEquals("site:pass:rail\npass", editing)
        rule.runOnIdle { editing = "site:pass:rail" }
        site()

        fun ask() {
            click("연결 옵션")
            await("연결 끊기")
            click("연결 끊기")
            await("pass.example.com 연결을 끊을까요?")
        }
        fun deletes() = server.requests.count { it.method == "DELETE" }
        ask()
        click("취소")
        gone("pass.example.com 연결을 끊을까요?")
        assertEquals("site:pass:rail", editing)
        assertEquals(0, deletes())

        ask()
        catalog(listOf(rail, table))
        click("연결 끊기")
        rule.waitUntil(5_000) { editing == null }
        summaryCounts(1)
        rule.waitUntil(5_000) { !marked(rail) }
        assertEquals(1, deletes())
    }

    private fun myList() = show { MyTab({}, { emptyList() }, NotificationSetting(), "콩이", PermissionUi(), onTalk = {}, vault = vault) }

    /** 「나의 피클」의 연결 칸이 [number] 개로 떴다. */
    private fun block(number: Int) = rule.waitUntil(5_000) { inside("my-connected-title", hasText("$number")) == 1 }

    private fun versionShown() = rule.onNode(hasText("앱 버전", substring = true)).assertExists()

    private fun add() = rule.onNode(hasContentDescription("연결 추가"))

    @Test
    fun 나의_피클의_연결_칸은_개수와_아이콘_다섯과_더하기다() {
        serve(listOf(rail.copy(icon = true, linked = listOf("account" to "c1")), table))
        pictures["/v1/connect-catalog/rail/icon"] = picture()
        accounts("c1", "c2", "c3", "c4", "c5", "c6")
        myList()
        block(6)
        rule.waitUntil(5_000) { inside("my-connected-icons", hasTestTag("catalog-image:rail")) == 1 }
        assertEquals(5, inside("my-connected-icons", tagged("catalog-")))
        assertEquals(4, inside("my-connected-icons", tagged("catalog-letter:")))
        add().assertExists()
        versionShown()
        shoot("my-connected")
    }

    @Test
    fun 제목과_더하기는_연결_화면이고_아이콘은_연결됨이며_뒤로는_나의_피클이다() {
        serve()
        accounts("c1")
        myList()
        block(1)
        tap("my-connected-title")
        await("암호화로 보호 중이에요")
        back()
        block(1)
        add().performClick()
        await("암호화로 보호 중이에요")
        back()
        block(1)

        tap("my-connected-icons")
        await("c1@example.com")
        assertEquals(0, count("암호화로 보호 중이에요"))
        click("c1@example.com")
        await("연결 끊기")
        back()
        await("c1@example.com")
        back()
        block(1)
        tap("my-connected-icons")
        await("c1@example.com")
        close()
        block(1)

        // 연결 화면을 거쳐 연 「연결됨」의 뒤로는 연결 화면이다.
        tap("my-connected-title")
        summaryCounts(1)
        tap("connected-summary")
        await("c1@example.com")
        back()
        await("암호화로 보호 중이에요")
    }

    @Test
    fun 연결이_없으면_개수_없이_더하기만_있다() {
        serve()
        myList()
        rule.waitUntilAtLeastOneExists(hasContentDescription("연결 추가"), 5_000)
        assertEquals(1, inside("my-connected-title", SemanticsMatcher.keyIsDefined(SemanticsProperties.Text)))
        assertEquals(0, tag("my-connected-icons"))
        versionShown()
        shoot("my-connected-empty")
    }

    @Test
    fun 연결_목록을_못_받으면_지금의_줄이고_받으면_칸이다() {
        serve()
        accounts("c1")
        server.on("GET", "/v1/mcp/servers", "{}", 500)
        myList()
        rule.waitUntil(5_000) { server.count("/v1/mcp/servers") > 0 && server.count("/v1/connections") > 0 && server.count("/v1/connect-catalog") > 0 }
        rule.waitForIdle()
        await("연결된 앱 및 서비스")
        assertEquals(0, tag("my-connected-title"))
        versionShown()

        mcp("none")
        changed("mcp.changed")
        block(1)
    }

    @Test
    fun 목록을_켜지_않은_서버의_나의_피클은_지금_줄이다() {
        serve()
        accounts("c1")
        server.on("GET", "/v1/features", """{"connectCatalog":false}""")
        myList()
        rule.waitUntil(5_000) { server.count("/v1/features") > 0 }
        rule.waitForIdle()
        await("연결된 앱 및 서비스")
        assertEquals(0, tag("my-connected-title"))
        assertEquals(0, server.count("/v1/connect-catalog"))
        assertEquals(0, server.count("/v1/connections"))
        versionShown()
        shoot("my-list-off")
    }

    @Test
    fun 목록을_켜지_않은_서버는_지금_화면이다() {
        serve()
        server.on("GET", "/v1/features", """{"connectCatalog":false}""")
        show()
        await("지금 암호화로 보호하고 있어요")
        await("로그인")
        assertEquals(0, count("암호화로 보호 중이에요"))
        assertEquals(0, server.count("/v1/connect-catalog"))
    }
}

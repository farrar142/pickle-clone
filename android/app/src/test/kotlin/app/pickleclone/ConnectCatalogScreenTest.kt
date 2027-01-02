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
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ConnectFlow
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.ui.ACCESS_LOG
import app.pickleclone.ui.ConnectedApps
import app.pickleclone.ui.MyTab
import app.pickleclone.ui.NotificationSetting
import app.pickleclone.ui.PermissionUi
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.LocalSayInChat
import app.pickleclone.ui.proactive.ProactiveUi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.runBlocking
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
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI
import java.util.concurrent.CopyOnWriteArrayList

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
    private val proactive = ProactiveServer(harness.api, harness.sessions, MutableSharedFlow<ServerEvent.Proactive>(extraBufferCapacity = 4), flow)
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
    ) {
        val json: String
            get() {
                val links = linked.joinToString(",") { (kind, id) -> """{"kind":"$kind","id":"$id"}""" }
                val hash = if (icon) "\"0123456789abcdef\"" else "null"
                return """{"id":"$id","category":"$category","name":"$name","tagline":"$tagline","icon":$hash,"provider":"$name 주식회사","domain":"$id.example.com","builtin":null,"linked":[$links],"connectable":null}"""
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

    private fun login(vararg ids: String) {
        node.items = ids.joinToString(",", "[", "]") {
            """{"id":"$it","keyId":"k","kind":"login","site":"$it.example.com","username":"sky@example.com","record":{"v":1,"id":"r","user_id":"u","key_id":"k","custody":"c","kind":"vault_password","provider":"vault","nonce":"n","ct":"c"}}"""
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
        click("예시우편")
        assertNull(editing)
        tap("service:rail")
        assertEquals("pass", editing)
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

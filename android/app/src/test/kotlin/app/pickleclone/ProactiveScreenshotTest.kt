package app.pickleclone

import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.hasSetTextAction
import app.pickleclone.ui.PHONE_CONTACTS_PAGE
import app.pickleclone.ui.peer.LocalContacts
import app.pickleclone.protocol.PhonebookAccess
import app.pickleclone.ui.peer.PhonebookUi
import app.pickleclone.ui.peer.ContactsUi
import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ConnectFlow
import app.pickleclone.protocol.ConnectRequest
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.ui.ConnectedApps
import app.pickleclone.ui.proactive.ConnectOverlay
import app.pickleclone.ui.proactive.ConnectSection
import app.pickleclone.ui.proactive.ExploreTab
import app.pickleclone.ui.proactive.KnownByPickle
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveReady
import app.pickleclone.ui.proactive.ProactiveUi
import app.pickleclone.ui.proactive.SchedulesScreen
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.tab_explore
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog
import java.io.File

/**
 * 일정·연결·둘러보기·연결된 앱·알게 된 것 화면을 그린다. 늘 그려 보고, 그림 파일은 폴더를 줄 때만 남긴다:
 * ./gradlew :app:testProdDebugUnitTest --tests '*ProactiveScreenshotTest' -Ppickle.screenshotDir=<폴더> (android/ 기준)
 */
@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "+w412dp-h915dp-xhdpi")
class ProactiveScreenshotTest {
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

    private fun show(ready: ProactiveReady = ProactiveReady(schedules = true), content: @Composable () -> Unit) = rule.setContent {
        PickleTheme {
            CompositionLocalProvider(LocalProactive provides ProactiveUi(ready, proactive)) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { content() }
            }
        }
    }

    private fun await(text: String) = rule.waitUntilAtLeastOneExists(hasText(text), 5_000)

    private fun shoot(name: String, view: View = rule.activity.window.decorView) {
        rule.waitForIdle()
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        val dir = System.getProperty("pickle.screenshotDir").orEmpty()
        if (dir.isEmpty()) return
        File(dir).mkdirs()
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun shootDialog(name: String) {
        rule.waitForIdle()
        shoot(name, ShadowDialog.getLatestDialog().window!!.decorView)
    }

    @Test
    fun 예약한_작업() {
        server.on(
            "GET",
            "/v1/schedules",
            """{"schedules":[
            {"id":"s0","kind":"reminder","madeBy":"pickle","title":"치과 예약","instruction":"치과 예약","rule":{"every":"once","date":"2999-12-26","time":"09:00"},"nextAt":"2999-12-26T00:00:00Z","state":"on","version":1},
            {"id":"s1","kind":"task","madeBy":"user","title":"장보기","instruction":"장 볼 것 챙겨 줘","rule":{"every":"weekly","weekday":6,"time":"10:00"},"nextAt":"2999-01-01T00:00:00Z","state":"on","version":1},
            {"id":"s2","kind":"reminder","madeBy":"user","title":"약 먹기","instruction":"약 먹기","rule":{"every":"daily","time":"08:00"},"nextAt":null,"state":"paused","version":1}]}""",
        )
        server.on(
            "GET",
            "/v1/schedules/s1/runs",
            """{"runs":[{"id":"r1","status":"succeeded","finishedAt":"2026-12-23T23:00:00Z"},{"id":"r2","status":"skipped","finishedAt":"2026-12-22T23:00:00Z"},{"id":"r3","status":"failed","finishedAt":"2026-12-21T23:00:00Z"}]}""",
        )
        show { SchedulesScreen {} }
        await("장보기")
        shoot("schedule-list")
        rule.onNodeWithText("장보기").performClick()
        await("완료")
        shoot("schedule-detail")
        rule.onNodeWithText("삭제").performClick()
        shootDialog("schedule-delete")
        rule.onNodeWithText("취소").performClick()
        rule.onNodeWithText("수정").performClick()
        shoot("schedule-edit")
    }

    @Test
    fun 연결() {
        server.on(
            "GET",
            "/v1/connections",
            """{"available":["google","naver"],"connections":[
            {"id":"c1","provider":"google","accountEmail":"sky@example.test","mailOn":true,"calendarOn":true,"status":"connected","sync":{"status":"reading","done":120,"total":400}},
            {"id":"c2","provider":"google","accountEmail":"sea@example.test","mailOn":true,"calendarOn":false,"status":"reconnect","granted":{"mail":true,"calendar":false}}]}""",
        )
        show { Column(Modifier.verticalScroll(rememberScrollState())) { ConnectSection(vault) {} } }
        await("sky@example.test")
        shoot("connect-section")
        rule.onAllNodes(hasText("연결 끊기"))[0].performClick()
        rule.onNodeWithText("기억도 지우기").performClick()
        shootDialog("connect-disconnect")
    }

    @Test
    fun 구글_연결_안내() {
        flow.open(ConnectRequest())
        show { ConnectOverlay(vault) }
        shoot("connect-consent-google")
    }

    @Test
    fun 네이버_연결_안내() {
        flow.open(ConnectRequest(ConnectRequest.NAVER))
        show { ConnectOverlay(vault) }
        shoot("connect-consent-naver")
        rule.onNodeWithText("비밀번호 입력으로 가기").performClick()
        await("동의하고 연결")
        shoot("connect-naver-input")
    }

    @Test
    fun 둘러보기() {
        server.on(
            "GET",
            "/v1/explore",
            """{"cards":[
            {"id":"c1","group":"popular","title":"이번 주 할 일","body":"한 주를 미리 챙겨요.","message":"이번 주 할 일을 정리해 줘"},
            {"id":"c2","group":"popular","title":"연말 선물 고르기","body":"예산에 맞는 선물을 비교해요.","message":"선물을 골라 줘"},
            {"id":"c3","group":"suggestion","title":"치과 가기 전에","body":"가는 길과 걸리는 시간을 챙겨요.","message":"치과 가는 길을 알려 줘"}],"pending":false,"refreshesLeft":3}""",
        )
        server.on("DELETE", "/v1/explore/c2", "", 204)
        show { ExploreTab(Res.string.tab_explore, "콩이") {} }
        await("이번 주 할 일")
        shoot("explore-list")
        rule.onNodeWithText("이번 주 할 일").performClick()
        shoot("explore-detail")
    }

    @Test
    fun 둘러보기_실패() {
        server.on("GET", "/v1/explore", "{}", 500)
        show { ExploreTab(Res.string.tab_explore, "콩이") {} }
        await("불러오지 못했어요")
        shoot("explore-failed")
    }

    @Test
    fun 휴대폰_연락처는_접근_허용_카드에서_그_화면으로_간다() {
        runBlocking { vault.createKey() }
        server.on("GET", "/v1/connections", """{"available":[],"connections":[]}""")
        val contacts = ContactsUi(FakeContacts(), "https://pickle.example.test", phonebook = PhonebookUi(FakePhonebook(), FakePhone(PhonebookAccess.None)))
        var editing by mutableStateOf<String?>(null)
        show { CompositionLocalProvider(LocalContacts provides contacts) { ConnectedApps(vault, editing) { editing = it } } }
        await("접근 허용")
        rule.onNodeWithText("접근 허용").performClick()
        rule.waitUntil(5_000) { editing == PHONE_CONTACTS_PAGE }
        await("동의하고 연결")
    }

    @Test
    fun 목록에_없는_서비스는_검색어로_연결을_부탁한다() {
        server.on("GET", "/v1/connections", """{"available":[],"connections":[]}""")
        server.on("GET", "/v1/features", """{"connectRequests":true}""")
        server.on("POST", "/v1/connection-requests", "", 204)
        show { Column(Modifier.verticalScroll(rememberScrollState())) { ConnectSection(vault) {} } }
        await("연결 추가")
        rule.onNodeWithText("연결 추가").performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
        rule.onNode(hasSetTextAction()).performTextInput("메모 앱")
        await("「메모 앱」 연결 부탁하기")
        rule.onNodeWithText("「메모 앱」 연결 부탁하기").performClick()
        await("「메모 앱」 연결을 부탁했어요")
    }

    @Test
    fun 연결된_앱과_저장한_로그인() {
        runBlocking { vault.createKey(); vault.saveLogin("req-0", "shop.example", "sky@example.test", "fake-password-000") }
        val record = node.sent("POST", "/v1/vault/requests/req-0/complete").single().getValue("record")
        node.items = """[{"id":"item-1","keyId":"k","kind":"login","site":"shop.example","username":"sky@example.test","hasTotp":true,"record":$record}]"""
        server.on("GET", "/v1/connections", """{"available":["google"],"connections":[]}""")
        var editing by mutableStateOf<String?>(null)
        show { ConnectedApps(vault, editing) { editing = it } }
        await("shop.example")
        shoot("apps-list")
        rule.onNodeWithText("shop.example").performClick()
        await("저장됨 · 바꾸려면 입력")
        shoot("apps-login-edit")
        rule.onNodeWithText("연결 끊기").performClick()
        shootDialog("apps-disconnect")
    }

    @Test
    fun 알게_된_것() {
        server.on("GET", "/v1/schedules", """{"schedules":[]}""")
        server.on(
            "GET",
            "/v1/memories",
            """{"memories":[
            {"id":"m1","kind":"interest","text":"금요일마다 팀 회의가 있어요","source":"calendar","observedAt":"2026-12-19T03:00:00Z","confirmed":false},
            {"id":"m2","kind":"interest","text":"김하늘과 자주 메일을 주고받아요","source":"gmail","observedAt":"2026-12-18T03:00:00Z","confirmed":true}]}""",
        )
        show(ProactiveReady(memories = true)) { KnownByPickle({ true }) {} }
        await("모두 삭제")
        shoot("memories-learned")
        rule.onNodeWithText("모두 삭제").performClick()
        shootDialog("memories-delete-all")
    }

}

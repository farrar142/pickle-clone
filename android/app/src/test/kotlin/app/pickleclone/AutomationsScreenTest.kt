package app.pickleclone

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.ReportChatSeen
import app.pickleclone.ui.proactive.BubbleExtras
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveReady
import app.pickleclone.ui.proactive.ProactiveUi
import app.pickleclone.ui.proactive.SchedulesScreen
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class AutomationsScreenTest {
    @get:Rule
    val rule = createComposeRule(screenEffects())

    private val fake = FakeServer()
    private val events = MutableSharedFlow<ServerEvent.Proactive>(extraBufferCapacity = 4)

    @After
    fun down() = fake.shutdown()

    private fun show(content: @Composable () -> Unit) {
        val api = PickleApi(fake.baseUrl)
        val sessions = SessionManager(api, InMemorySessionStore().apply { save(StoredSession("a", "r", "u1")) })
        val server = ProactiveServer(api, sessions, events)
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(ProactiveReady(schedules = true), server)) { content() }
            }
        }
    }

    private fun bubble(card: String?) {
        val body = JsonObject(
            listOfNotNull("text" to JsonPrimitive("지켜볼게요"), "automationId" to JsonPrimitive("a1"), card?.let { "automationCard" to JsonPrimitive(it) }).toMap(),
        )
        show { BubbleExtras(ChatItem("m:1", "1", null, "pickle", "text", body, 1)) }
    }

    private fun await(text: String) = rule.waitUntil(5_000) { rule.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }

    private fun requests(method: String) = fake.requests.filter { it.method == method }

    private fun automation(state: String = "on", extra: String = "") =
        """{"id":"a1","title":"면접 메일","triggerType":"mail","condition":"면접 메일","action":"notify","instruction":"알려 줘","state":"$state","nextCheckAt":"2999-01-01T00:00:00Z","version":2,"ringAtNight":false$extra}"""

    private fun routes(vararg automations: String) {
        fake.on("GET", "/v1/schedules", """{"schedules":[]}""")
        fake.on("GET", "/v1/automations", """{"automations":[${automations.joinToString(",")}]}""")
        fake.on("GET", "/v1/automations/a1/runs", """{"runs":[{"id":"r1","at":"2026-12-21T00:00:00Z","status":"delivered","startedAt":null,"finishedAt":null}]}""")
        fake.on("PATCH", "/v1/automations/a1", "{}")
        fake.on("DELETE", "/v1/automations/a1", "", 204)
    }

    @Test
    fun 지켜보는_것을_열어_밤에도_알림만_고친다() {
        routes(automation())
        show { SchedulesScreen {} }
        await("지켜보는 것")
        rule.onNodeWithText("면접 메일").performClick()
        await("알렸어요")
        rule.onNodeWithText("수정").performClick()
        rule.onNodeWithText("밤에도 알림").performClick()
        rule.onNodeWithText("저장").performClick()
        rule.waitUntil(5_000) { requests("PATCH").isNotEmpty() }
        assertEquals("""{"version":2,"ringAtNight":true}""", requests("PATCH").single().body.readUtf8())
    }

    @Test
    fun 알리기만_하는_지켜보기는_페이지_이름을_보이고_할_일_칸_없이_주소는_읽기만_한다() {
        routes(
            """{"id":"a1","title":"shop.test · 값","triggerType":"web","condition":"50,000원 아래","action":"notify","instruction":"5만원 아래면 알려 줘","state":"on","version":1,"ringAtNight":false,"below":50000,"url":"https://shop.test/p/1","page":"「파란 머그」"}""",
        )
        show { SchedulesScreen {} }
        await("「파란 머그」")
        rule.onNodeWithText("shop.test · 값").performClick()
        await("알렸어요")
        rule.onNodeWithText("「파란 머그」").assertExists()
        rule.onNodeWithText("5만원 아래면 알려 줘").assertDoesNotExist()
        rule.onNodeWithText("수정").performClick()
        rule.onNodeWithText("할 일").assertDoesNotExist()
        rule.onNodeWithText("https://shop.test/p/1").assertExists()
        rule.onNodeWithText("50000").performTextReplacement("55000")
        rule.onNodeWithText("저장").performClick()
        rule.waitUntil(5_000) { requests("PATCH").isNotEmpty() }
        assertEquals("""{"version":1,"below":55000}""", requests("PATCH").single().body.readUtf8())
    }

    @Test
    fun 작업을_시작하는_자동화의_빈_할_일_칸에는_예시가_보인다() {
        routes(automation().replace("\"notify\"", "\"task\""))
        show { SchedulesScreen {} }
        await("면접 메일")
        rule.onNodeWithText("면접 메일").performClick()
        await("알렸어요")
        rule.onNodeWithText("수정").performClick()
        rule.onNodeWithText("알려 줘").performTextReplacement("")
        rule.onNodeWithText("도착한 메일의 첨부를 정리해 줘").assertExists()
    }

    @Test
    fun 간격을_고치고_틀린_값은_저장하지_않는다() {
        routes(
            """{"id":"a1","title":"물 마시기","triggerType":"cycle","condition":"2시간마다","action":"notify","instruction":"물","state":"on","version":1,"ringAtNight":false,"cycle":{"every":"hours","hours":2}}""",
        )
        show { SchedulesScreen {} }
        await("물 마시기")
        rule.onNodeWithText("물 마시기").performClick()
        rule.onNodeWithText("수정").performClick()
        rule.onNodeWithText("2").performTextReplacement("1")
        rule.onNodeWithText("2에서 12 사이로 적어 주세요").assertExists()
        rule.onNodeWithText("저장").performClick()
        rule.onNodeWithText("1").performTextReplacement("3")
        rule.onNodeWithText("저장").performClick()
        rule.waitUntil(5_000) { requests("PATCH").isNotEmpty() }
        assertEquals("""{"version":1,"cycle":{"hours":3}}""", requests("PATCH").single().body.readUtf8())
    }

    @Test
    fun 멈춘_까닭을_보이고_지운다() {
        routes(automation("paused", ""","pausedReason":"disconnected""""))
        show { SchedulesScreen {} }
        await("연결이 끊겼어요")
        rule.onNodeWithText("면접 메일").performClick()
        await("다시 시작")
        rule.onNodeWithText("삭제").performClick()
        rule.onNodeWithText("「면접 메일」 자동화를 삭제할까요?").assertExists()
        rule.onAllNodesWithText("삭제")[1].performClick()
        rule.waitUntil(5_000) { requests("DELETE").isNotEmpty() }
        assertEquals("/v1/automations/a1", requests("DELETE").single().path)
    }

    @Test
    fun 연결이_없어_다시_시작하지_못하면_까닭과_연결_단추를_보인다() {
        routes(automation("paused", ""","pausedReason":"disconnected""""))
        fake.on("PATCH", "/v1/automations/a1", """{"error":{"code":"disconnected","message":"연결이 없어요."}}""", 409)
        show { SchedulesScreen {} }
        await("면접 메일")
        rule.onNodeWithText("면접 메일").performClick()
        await("다시 시작")
        rule.onNodeWithText("다시 시작").performClick()
        await("연결이 없어요.")
        rule.onNodeWithText("구글 연결").assertExists()
        rule.onNodeWithText("네이버 연결").assertExists()
    }

    @Test
    fun 연결하고_돌아오면_이어서_켠다() {
        routes(automation("paused", ""","pausedReason":"disconnected""""))
        fake.on("PATCH", "/v1/automations/a1", """{"error":{"code":"disconnected","message":"연결이 없어요."}}""", 409)
        show { SchedulesScreen {} }
        await("면접 메일")
        rule.onNodeWithText("면접 메일").performClick()
        await("다시 시작")
        rule.onNodeWithText("다시 시작").performClick()
        await("연결이 없어요.")
        rule.waitForIdle()

        routes(automation())
        events.tryEmit(ServerEvent.Proactive(2, "connection.updated", JsonObject(mapOf("linked" to JsonPrimitive("google")))))
        await("일시정지")
        rule.onNodeWithText("연결이 없어요.").assertDoesNotExist()
        rule.onNodeWithText("구글 연결").assertDoesNotExist()
        // 화면이 「일시정지」를 보여도 두 번째 PATCH 는 아직 서버에 안 닿았을 수 있다.
        rule.waitUntil(5_000) { requests("PATCH").size >= 2 }
        assertEquals(2, requests("PATCH").size)
    }

    @Test
    fun 앞_서버에서는_예약만_보인다() {
        fake.on("GET", "/v1/schedules", """{"schedules":[{"id":"s1","kind":"task","madeBy":"user","title":"장보기","instruction":"장보기","rule":{"every":"daily","time":"09:00"},"nextAt":null,"state":"on","version":1}]}""")
        show { SchedulesScreen {} }
        await("장보기")
        rule.onNodeWithText("지켜보는 것").assertDoesNotExist()
        rule.onNodeWithText("불러오지 못했어요", substring = true).assertDoesNotExist()
    }

    @Test
    fun 만든_말풍선의_지우기() {
        routes(automation())
        bubble("made")
        await("지우기")
        rule.onNodeWithText("지우기").performClick()
        await("「면접 메일」 자동화를 삭제할까요?")
        rule.onAllNodesWithText("지우기")[1].performClick()
        await("삭제했어요")
        assertEquals("/v1/automations/a1", requests("DELETE").single().path)
    }

    @Test
    fun 지운_자동화의_말풍선은_삭제했어요다() {
        routes()
        fake.on("GET", "/v1/automations/a1/runs", """{"error":{"code":"not_found"}}""", 404)
        bubble("made")
        await("삭제했어요")
    }

    @Test
    fun 로그인_카드는_이어서_로그인을_보낸다() {
        routes(automation("paused", ""","pausedReason":"login""""))
        fake.on("POST", "/v1/automations/a1/login", "{}")
        bubble("login")
        await("이어서 로그인")
        rule.onNodeWithText("그만 지켜보기").assertExists()
        rule.onNodeWithText("이어서 로그인").performClick()
        rule.waitUntil(5_000) { requests("POST").isNotEmpty() }
        assertEquals("/v1/automations/a1/login", requests("POST").single().path)
    }

    @Test
    fun 다시_켜진_자동화의_로그인_카드에는_단추가_없다() {
        routes(automation())
        bubble("login")
        rule.waitUntil(5_000) { fake.count("/v1/automations") >= 1 }
        rule.waitForIdle()
        rule.onNodeWithText("이어서 로그인").assertDoesNotExist()
    }

    @Test
    fun 채팅이_보이면_새_말마다_알린다() {
        fake.on("POST", "/v1/chat/seen", "{}")
        var last by mutableStateOf("m:1")
        show {
            ReportChatSeen(last)
            app.pickleclone.designsystem.Text(last)
        }
        rule.waitUntil(5_000) { requests("POST").size == 1 }
        rule.runOnIdle { last = "m:2" }
        rule.onNodeWithText("m:2").assertExists()
        rule.waitUntil(5_000) { requests("POST").size == 2 }
        assertEquals("/v1/chat/seen", requests("POST").last().path)
    }
}

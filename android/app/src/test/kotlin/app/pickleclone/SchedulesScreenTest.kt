package app.pickleclone

import okhttp3.mockwebserver.SocketPolicy
import okhttp3.mockwebserver.MockResponse
import android.app.Application
import android.app.NotificationManager
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.StoredSession
import app.pickleclone.push.AppForeground
import app.pickleclone.push.PushNotifier
import app.pickleclone.ui.proactive.BubbleExtras
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveReady
import app.pickleclone.ui.proactive.ProactiveUi
import app.pickleclone.ui.proactive.SchedulesScreen
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class SchedulesScreenTest {
    @get:Rule
    val rule = createComposeRule()

    private val fake = FakeServer()

    @After
    fun down() = fake.shutdown()

    private val events = MutableSharedFlow<ServerEvent.Proactive>(extraBufferCapacity = 4)

    private fun bubble(vararg extra: Pair<String, JsonPrimitive>) {
        val body = JsonObject(mapOf("text" to JsonPrimitive("예약했어요"), "scheduleId" to JsonPrimitive("s1"), *extra))
        show { BubbleExtras(ChatItem("m:1", "1", null, "pickle", "text", body, 1)) }
    }

    private val gone = """{"error":{"code":"not_found","message":"찾을 수 없어요."}}"""

    private fun show(content: @androidx.compose.runtime.Composable () -> Unit) {
        val api = PickleApi(fake.baseUrl)
        val sessions = SessionManager(api, InMemorySessionStore().apply { save(StoredSession("a", "r", "u1")) })
        val server = ProactiveServer(api, sessions, events)
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(ProactiveReady(schedules = true), server)) { content() }
            }
        }
    }

    private fun await(text: String) = rule.waitUntil(5_000) { rule.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }

    private fun requests(method: String) = fake.requests.filter { it.method == method }

    private val list = """{"schedules":[
        {"id":"s1","kind":"task","madeBy":"user","title":"상영 시간표 찾기","instruction":"상영 시간표 찾기","rule":{"every":"weekly","weekday":1,"time":"09:00"},"nextAt":"2999-01-01T00:00:00Z","state":"on","version":3},
        {"id":"s2","kind":"reminder","madeBy":"pickle","title":"약 먹기","instruction":"약 먹기","rule":{"every":"once","date":"2999-01-02","time":"08:00"},"nextAt":null,"state":"paused","version":1}]}"""

    private fun routes() {
        fake.on("GET", "/v1/schedules", list)
        fake.on("GET", "/v1/schedules/s1/runs", """{"runs":[{"id":"r1","status":"succeeded","startedAt":"2026-12-21T00:00:00Z","finishedAt":"2026-12-21T00:01:00Z"}]}""")
        fake.on("PATCH", "/v1/schedules/s1", "{}")
        fake.on("DELETE", "/v1/schedules/s1", "", 204)
    }

    @Test
    fun 목록에서_자세히로_가서_멈추고_확인_뒤에_지운다() {
        routes()
        show { SchedulesScreen {} }
        await("상영 시간표 찾기")
        rule.onNodeWithText("반복성").assertExists()
        rule.onNodeWithText("일시정지됨").assertExists()
        rule.onNodeWithText("피클이 만듦", substring = true).assertExists()
        rule.onNodeWithText("상영 시간표 찾기").performClick()
        await("완료")
        rule.onNodeWithText("일시정지").performClick()
        rule.waitUntil(5_000) { requests("PATCH").isNotEmpty() }
        assertEquals("""{"version":3,"state":"paused"}""", requests("PATCH").single().body.readUtf8())
        // 답을 받은 뒤에야 단추가 다시 눌린다. 그 뒤에 목록을 다시 읽는다.
        rule.waitUntil(5_000) { fake.count("/v1/schedules") >= 2 }
        rule.onNodeWithText("삭제").performClick()
        assertTrue(requests("DELETE").isEmpty())
        rule.onAllNodesWithText("삭제")[1].performClick()
        await("반복성")
        assertEquals("/v1/schedules/s1", requests("DELETE").single().path)
    }

    @Test
    fun 일시정지한_예약은_상세에도_상태가_보인다() {
        routes()
        show { SchedulesScreen {} }
        await("약 먹기")
        rule.onNodeWithText("약 먹기").performClick()
        await("다시 시작")
        rule.onNodeWithText("일시정지됨", substring = true).assertExists()
    }

    @Test
    fun 비밀번호를_다시_정해_멈춘_예약은_까닭을_적는다() {
        fake.on("GET", "/v1/schedules", list.replace(""""state":"paused",""", """"state":"paused","pausedReason":"reset","""))
        show { SchedulesScreen {} }
        await("약 먹기")
        rule.onNodeWithText("비밀번호를 다시 정해서 멈췄어요", substring = true).assertExists()
    }

    @Test
    fun 시각만_고치면_규칙만_보낸다() {
        routes()
        show { SchedulesScreen {} }
        await("상영 시간표 찾기")
        rule.onNodeWithText("상영 시간표 찾기").performClick()
        rule.onNodeWithText("수정").performClick()
        rule.onNodeWithText("09:00").performClick()
        rule.onNodeWithContentDescription("10시간").performClick()
        rule.onNodeWithContentDescription("분 선택", substring = true).performClick()
        rule.onNodeWithContentDescription("30분").performClick()
        rule.onNodeWithText("확인").performScrollTo().performClick()
        rule.onNodeWithText("저장").performClick()
        rule.waitUntil(5_000) { requests("PATCH").isNotEmpty() }
        assertEquals("""{"version":3,"rule":{"every":"weekly","time":"10:30","weekday":1}}""", requests("PATCH").single().body.readUtf8())
    }

    @Test
    fun 말풍선의_지우기() {
        routes()
        bubble()
        await("예약 삭제")
        rule.onNodeWithText("예약 삭제").performClick()
        await("「상영 시간표 찾기」 예약을 삭제할까요?")
        rule.onNodeWithText("삭제").performClick()
        await("삭제했어요")
    }

    @Test
    fun 브리핑_말풍선은_매일_받기를_그만둔다() {
        routes()
        bubble("scheduleKind" to JsonPrimitive("briefing"))
        await("브리핑 그만 받기")
        rule.onNodeWithText("브리핑 그만 받기").performClick()
        rule.onNodeWithText("아침 브리핑을 그만 받을까요?").assertExists()
        rule.onNodeWithText("그만 받기").performClick()
        await("브리핑을 그만 받아요")
    }

    @Test
    fun 다른_데서_지운_예약의_말풍선은_처음부터_삭제했어요다() {
        fake.on("GET", "/v1/schedules/s1/runs", gone, 404)
        bubble()
        await("삭제했어요")
        rule.onNodeWithText("예약 삭제").assertDoesNotExist()
    }

    @Test
    fun 확인하지_못하면_지웠다고_하지_않는다() {
        fake.on("GET", "/v1/schedules/s1/runs", "{}", 500)
        bubble()
        await("예약 삭제")
        rule.onNodeWithText("삭제했어요").assertDoesNotExist()
    }

    @Test
    fun 보는_중에_지워지면_말풍선이_바뀐다() {
        routes()
        bubble()
        await("예약 삭제")
        fake.on("GET", "/v1/schedules/s1/runs", gone, 404)
        events.tryEmit(ServerEvent.Proactive(1, "schedule.updated", JsonObject(mapOf("scheduleId" to JsonPrimitive("s1")))))
        await("삭제했어요")
    }

    @Test
    fun 예약_알림은_예약한_작업_채널로_뜬다() {
        val context: Application = ApplicationProvider.getApplicationContext()
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        AppForeground.reset()
        assertTrue(PushNotifier(context).handle(mapOf("type" to "schedule", "scheduleId" to "s1", "title" to "예약한 알림이 있어요")))
        val manager = context.getSystemService(NotificationManager::class.java)
        assertEquals("예약한 작업", manager.getNotificationChannel("schedule").name.toString())
        assertEquals(1, shadowOf(manager).size())
    }

    @Test
    fun 저장_응답을_못_받으면_알_수_없다고_하고_항목에_대해_바로_묻는다() {
        routes()
        fake.handler = { r -> MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST).takeIf { r.method == "PATCH" } }
        val said = mutableListOf<String>()
        show { CompositionLocalProvider(app.pickleclone.ui.proactive.LocalSayInChat provides { said += it }) { SchedulesScreen {} } }
        await("상영 시간표 찾기")
        rule.onNodeWithText("상영 시간표 찾기").performClick()
        await("완료")
        rule.onNodeWithText("일시정지").performClick()
        await("저장됐는지 알 수 없어요. 다시 시도해 확인해 주세요.")
        rule.onNodeWithText("이 항목으로 대화").performScrollTo().performClick()
        assertEquals(listOf("「상영 시간표 찾기」에 대해 더 알려줘."), said)
    }
}

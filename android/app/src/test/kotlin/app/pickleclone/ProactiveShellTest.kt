package app.pickleclone

import android.app.Application
import android.app.NotificationManager
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.onLast
import androidx.test.core.app.ApplicationProvider
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.interpreter.resolveBundle
import app.pickleclone.interpreter.toValue
import app.pickleclone.protocol.ChatState
import app.pickleclone.push.AppForeground
import app.pickleclone.push.Notice
import app.pickleclone.push.PushNotifier
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveReady
import app.pickleclone.ui.proactive.ProactiveUi
import app.pickleclone.ui.proactive.cardTypes
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.coroutines.flow.MutableSharedFlow
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.StoredSession
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ProactiveShellTest {
    @get:Rule
    val rule = createComposeRule()

    private val all = ProactiveReady(connections = true, memories = true, schedules = true, explore = true)

    private val fake = FakeServer()

    @After
    fun down() = fake.shutdown()

    private fun server(): ProactiveServer {
        val api = PickleApi(fake.baseUrl)
        val sessions = SessionManager(api, InMemorySessionStore().apply { save(StoredSession("a", "r", "u1")) })
        return ProactiveServer(api, sessions, MutableSharedFlow())
    }

    private fun home(ready: ProactiveReady, server: ProactiveServer? = null) = rule.setContent {
        PickleTheme {
            CompositionLocalProvider(LocalProactive provides ProactiveUi(ready, server)) {
                ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {})
            }
        }
    }

    @Test
    fun 채워지기_전에는_새_화면이_보이지_않는다() {
        home(ProactiveReady(connections = false, memories = false, schedules = false, explore = false))
        rule.onNodeWithText("삐뺘").performClick()
        rule.onNodeWithText("예약한 작업").assertDoesNotExist()
        rule.tab("둘러보기")
        rule.onNodeWithText("준비 중이에요").assertExists()
    }

    @Test
    fun 프로필에서_예약한_작업으로_간다() {
        fake.on("GET", "/v1/schedules", """{"schedules":[]}""")
        home(all, server())
        rule.onNodeWithText("삐뺘").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("예약한 작업").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("예약한 작업").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("예약한 작업이 없어요").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithContentDescription("뒤로").performClick()
        rule.onNodeWithContentDescription("뒤로").performClick()
        rule.onNodeWithText("예약한 작업").assertDoesNotExist()
    }

    @Test
    fun 프로필에서_한_일을_열고_작업_내역까지_간다() {
        fake.on("GET", "/v1/history", """{"items":[{"kind":"task","id":"t1","title":"맛집 찾기","status":"done","at":"2026-01-01T03:00:00.000Z"}],"next":null}""")
        fake.on("GET", "/v1/tasks/t1", """{"id":"t1","title":"맛집 찾기","status":"done","createdAt":"2026-01-01T03:00:00.000Z","steps":[{"label":"검색했어요","at":null}]}""")
        home(all, server())
        rule.onNodeWithText("삐뺘").performClick()
        fun await(text: String) = rule.waitUntil(5_000) { rule.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
        await("한 일")
        rule.onNodeWithText("한 일").performClick()
        await("맛집 찾기")
        rule.onNodeWithText("맛집 찾기").performClick()
        await("검색했어요")
    }

    @Test
    fun 프로필에서_함께한_추억을_읽고_고치고_지운다() {
        fake.on("GET", "/v1/diaries", """{"diaries":[{"id":"d1","title":"바다 이야기","body":"같이 바다 얘기를 했어요","fromDate":"2026-01-01","toDate":"2026-01-02"}]}""")
        fake.on("PATCH", "/v1/diaries/d1", "{}")
        fake.on("DELETE", "/v1/diaries/d1", "{}")
        home(all, server())
        rule.onNodeWithText("삐뺘").performClick()
        fun await(text: String) = rule.waitUntil(5_000) { rule.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
        await("함께한 추억")
        rule.onNodeWithText("함께한 추억").performClick()
        await("2026-01-01 ~ 2026-01-02")
        rule.onNodeWithText("바다 이야기").performClick()
        rule.onNodeWithText("고치기").performClick()
        rule.onNodeWithText("바다 이야기").performTextReplacement("산 이야기")
        rule.onNodeWithText("저장").performScrollTo().performClick()
        await("고치기")
        rule.onNodeWithText("지우기").performScrollTo().performClick()
        await("지우면 되살릴 수 없어요.")
        rule.onAllNodesWithText("지우기").onLast().performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("고치기").fetchSemanticsNodes().isEmpty() }
    }

    @Test
    fun 기능이_꺼진_서버에서는_프로필에_예약_줄이_없다() {
        fake.on("GET", "/v1/schedules", """{"schedules":[],"disabled":true}""")
        home(all, server())
        rule.onNodeWithText("삐뺘").performClick()
        rule.waitUntil(5_000) {
            rule.waitForIdle()
            fake.count("/v1/schedules") >= 1
        }
        rule.waitForIdle()
        rule.onNodeWithText("예약한 작업").assertDoesNotExist()
    }

    @Test
    fun 둘러보기_탭() {
        home(all)
        rule.tab("둘러보기")
        rule.onNodeWithText("당겨서 새로 고침").assertExists()
    }

    @Test
    fun 단추를_못_받는_카드는_안내_글을_그린다() {
        val bundle = parseBundle(java.io.File(System.getProperty("pickle.fixtures"), "bundles/connect-card.bundle.json").readText())!!
        val state = buildJsonObject {
            put("actionId", "a1"); put("version", 1); put("provider", "google"); put("title", "연결"); put("body", "본문"); put("buttonLabel", "연결하기"); put("status", "open")
        }.toValue()
        fun drawn(ready: Boolean) = resolveBundle(bundle, state, "2026-01-01T00:00:00.000Z", cardTypes(ready))!!.toValue().toString()
        assertTrue("앱을 업데이트하면 연결할 수 있어요" in drawn(false))
        assertFalse("연결하기" in drawn(false))
        assertTrue("연결하기" in drawn(true))
    }

    @Test
    fun 새_종류의_알림은_종류별_파일이_만든다() {
        val context: Application = ApplicationProvider.getApplicationContext()
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        AppForeground.reset()
        val manager = shadowOf(context.getSystemService(NotificationManager::class.java))
        val data = mapOf("type" to "unknown", "title" to "아침 브리핑이 준비됐어요")
        assertFalse(PushNotifier(context).handle(data))
        val notice = Notice("briefing", 10, "briefing", R.string.app_name, "아침 브리핑이 준비됐어요")
        assertTrue(PushNotifier(context, notices = listOf({ _, _ -> notice })).handle(data))
        assertEquals(1, manager.size())
    }
}

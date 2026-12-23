package kr.co.sandcorp.pickle

import android.app.Application
import android.app.NotificationManager
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.interpreter.parseBundle
import kr.co.sandcorp.pickle.interpreter.resolveBundle
import kr.co.sandcorp.pickle.interpreter.toValue
import kr.co.sandcorp.pickle.protocol.ChatState
import kr.co.sandcorp.pickle.push.AppForeground
import kr.co.sandcorp.pickle.push.Notice
import kr.co.sandcorp.pickle.push.PushNotifier
import kr.co.sandcorp.pickle.ui.ChatHomeScreen
import kr.co.sandcorp.pickle.ui.proactive.KnownByPickle
import kr.co.sandcorp.pickle.ui.proactive.LocalProactive
import kr.co.sandcorp.pickle.ui.proactive.ProactiveReady
import kr.co.sandcorp.pickle.ui.proactive.ProactiveUi
import kr.co.sandcorp.pickle.ui.proactive.cardTypes
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.coroutines.flow.MutableSharedFlow
import kr.co.sandcorp.pickle.protocol.InMemorySessionStore
import kr.co.sandcorp.pickle.protocol.PickleApi
import kr.co.sandcorp.pickle.protocol.ProactiveServer
import kr.co.sandcorp.pickle.protocol.SessionManager
import kr.co.sandcorp.pickle.protocol.StoredSession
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
        rule.onNodeWithText("둘러보기").performClick()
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
        rule.onNodeWithText("둘러보기").performClick()
        rule.onNodeWithText("당겨서 새로 고침").assertExists()
    }

    @Test
    fun 아는_것은_둘로_나뉜다() {
        rule.setContent { PickleTheme { CompositionLocalProvider(LocalProactive provides ProactiveUi(all)) { KnownByPickle {} } } }
        rule.onNodeWithText("내가 알려 준 것").assertExists()
        rule.onNodeWithText("메일·일정에서 알게 된 것").performClick()
        rule.onNodeWithText("아직 없어요").assertExists()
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
        val data = mapOf("type" to "briefing", "title" to "아침 브리핑이 준비됐어요")
        assertFalse(PushNotifier(context).handle(data))
        val notice = Notice("briefing", 10, "briefing", R.string.app_name, "아침 브리핑이 준비됐어요")
        assertTrue(PushNotifier(context, notices = listOf({ _, _ -> notice })).handle(data))
        assertEquals(1, manager.size())
    }
}

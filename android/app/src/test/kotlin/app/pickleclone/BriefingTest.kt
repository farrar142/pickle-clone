package app.pickleclone

import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ApplicationProvider
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.interpreter.toValue
import app.pickleclone.push.AppForeground
import app.pickleclone.push.PushNotifier
import app.pickleclone.ui.proactive.BriefingCard
import app.pickleclone.ui.proactive.ProactiveCard
import app.pickleclone.ui.proactive.withoutLinks
import kotlinx.serialization.json.Json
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
class BriefingTest {
    @get:Rule
    val rule = createComposeRule()

    private fun card(state: String) {
        val bundle = parseBundle(java.io.File(System.getProperty("pickle.fixtures"), "bundles/briefing-card.bundle.json").readText())!!
        val value = Json.parseToJsonElement(state).toValue()
        rule.setContent { PickleTheme { BriefingCard(ProactiveCard(bundle, value, "2026-01-01T00:00:00.000Z") { true }) } }
    }

    @Test
    fun 바깥_내용은_링크_없이_표시를_붙여_그린다() {
        card("""{"runId":"r1","title":"아침 브리핑","sections":[{"title":"밤사이","lines":["가게 · 할인 https://a.example/x?q=1 확인"]}],"note":null}""")
        rule.onNodeWithText("가게 · 할인  확인").assertExists()
        rule.onNodeWithText("https", substring = true).assertDoesNotExist()
        rule.onNodeWithText("바깥에서 온 내용").assertExists()
    }

    @Test
    fun 담긴_글이_없으면_표시를_붙이지_않는다() {
        card("""{"runId":"r1","title":"아침 브리핑","sections":[],"note":"앱을 열면 메일과 일정을 다시 읽어요"}""")
        rule.onNodeWithText("앱을 열면 메일과 일정을 다시 읽어요").assertExists()
        rule.onNodeWithText("바깥에서 온 내용").assertDoesNotExist()
    }

    @Test
    fun 주소_꼴은_지우고_메일_주소는_남긴다() {
        fun clean(s: String) = (withoutLinks(app.pickleclone.interpreter.Value.Str(s)) as app.pickleclone.interpreter.Value.Str).v
        assertEquals("보기  「」", clean("보기 www.a.example/p 「intent://x」"))
        assertEquals("여기  끝", clean("여기 a.example.com/reset 끝"))
        assertEquals("kim@example.com · 3.5/5", clean("kim@example.com · 3.5/5"))
    }

    @Test
    fun 알림_문구는_고정이다() {
        val context: Application = ApplicationProvider.getApplicationContext()
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        AppForeground.reset()
        assertTrue(PushNotifier(context).handle(mapOf("type" to "briefing", "title" to "다른 글")))
        val shown = shadowOf(context.getSystemService(NotificationManager::class.java)).allNotifications.single()
        assertEquals("아침 브리핑이 준비됐어요", shown.extras.getString(Notification.EXTRA_TITLE))
        assertEquals("briefing", shown.channelId)
        assertEquals(PushNotifier.ACTION_OPEN_CHAT, shadowOf(shown.contentIntent).savedIntent.action)
    }

    @Test
    fun 제안_알림은_서버의_제목을_쓰고_누르면_채팅이_열린다() {
        val context: Application = ApplicationProvider.getApplicationContext()
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        AppForeground.reset()
        assertTrue(PushNotifier(context).handle(mapOf("type" to "suggestion", "title" to "확인해 볼 것이 있어요")))
        val shown = shadowOf(context.getSystemService(NotificationManager::class.java)).allNotifications.single()
        assertEquals("확인해 볼 것이 있어요", shown.extras.getString(Notification.EXTRA_TITLE))
        assertEquals(PushNotifier.PEER_CHANNEL_ID, shown.channelId)
        assertEquals(PushNotifier.ACTION_OPEN_CHAT, shadowOf(shown.contentIntent).savedIntent.action)
    }
}

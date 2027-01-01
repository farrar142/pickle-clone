package app.pickleclone

import app.pickleclone.ui.LocalNotifier
import androidx.compose.runtime.CompositionLocalProvider
import android.app.NotificationChannel
import android.app.NotificationManager
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.Lifecycle
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.QuietHours
import app.pickleclone.ui.AppLock
import app.pickleclone.ui.DisplayStore
import app.pickleclone.ui.LocalAppLock
import app.pickleclone.push.PushNotifier
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.NotificationSetting
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** 기기 설정에서 끈 알림은 앱 안의 값과 상관없이 꺼짐으로 보인다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "+w360dp-h800dp-xhdpi")
class NotificationDeviceTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val manager get() = rule.activity.getSystemService(NotificationManager::class.java)

    private fun channel(id: String, importance: Int) = manager.createNotificationChannel(NotificationChannel(id, id, importance))

    @Before
    fun channels() {
        channel(PushNotifier.TASK_DONE_CHANNEL_ID, NotificationManager.IMPORTANCE_DEFAULT)
        channel(PushNotifier.PEER_CHANNEL_ID, NotificationManager.IMPORTANCE_HIGH)
    }

    private fun open() {
        rule.setContent {
            CompositionLocalProvider(LocalNotifier provides PushNotifier(rule.activity)) {
                PickleTheme {
                    ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {}, notifications = NotificationSetting(load = { true }, loadPeer = { true }))
                }
            }
        }
        rule.tab("나의 피클")
        rule.onNodeWithText("알림 설정").performScrollTo().performClick()
    }

    private fun comeBack() {
        rule.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        rule.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
    }

    private fun offRows() = rule.onAllNodes(androidx.compose.ui.test.hasText("기기에서 꺼짐")).fetchSemanticsNodes().size

    @Test
    fun 채널을_끄면_그_줄만_기기에서_꺼짐이고_누르면_채널_설정이_열린다() {
        channel(PushNotifier.PEER_CHANNEL_ID, NotificationManager.IMPORTANCE_HIGH)
        manager.getNotificationChannel(PushNotifier.PEER_CHANNEL_ID).importance = NotificationManager.IMPORTANCE_NONE
        open()
        assertEquals(1, offRows())
        rule.onNode(isToggleable()).assertIsOn()
        rule.onNodeWithText("삐뺘하고 다른 피클의 대화").performClick()
        val intent = shadowOf(rule.activity).nextStartedActivity
        assertEquals(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS, intent.action)
        assertEquals(PushNotifier.PEER_CHANNEL_ID, intent.getStringExtra(Settings.EXTRA_CHANNEL_ID))
        assertEquals(rule.activity.packageName, intent.getStringExtra(Settings.EXTRA_APP_PACKAGE))
    }

    @Test
    fun 앱_알림을_통째로_끄면_두_줄_다_꺼짐이고_설정에서_돌아오면_바로_바뀐다() {
        shadowOf(manager).setNotificationsEnabled(false)
        open()
        assertEquals(2, offRows())
        rule.onNodeWithText("작업 끝").performClick()
        assertEquals(Settings.ACTION_APP_NOTIFICATION_SETTINGS, shadowOf(rule.activity).nextStartedActivity.action)

        shadowOf(manager).setNotificationsEnabled(true)
        comeBack()
        rule.waitForIdle()
        assertEquals(0, offRows())
        assertEquals(2, rule.onAllNodes(isToggleable()).fetchSemanticsNodes().size)
    }

    @Test
    fun 조용한_시간은_끄거나_바꾸고_알림_내용_숨기기를_따로_켠다() {
        val saved = mutableListOf<QuietHours>()
        val lock = AppLock(MemoryDisplayStore()) { 0L }
        rule.setContent {
            CompositionLocalProvider(LocalNotifier provides PushNotifier(rule.activity), LocalAppLock provides lock) {
                PickleTheme {
                    ChatHomeScreen(
                        "삐뺘", ChatState(), {}, { _, _ -> }, {},
                        notifications = NotificationSetting(load = { true }, loadQuiet = { QuietHours(true, 23, 8) }, saveQuiet = { saved += it; true }),
                    )
                }
            }
        }
        rule.tab("나의 피클")
        rule.onNodeWithText("알림 설정").performScrollTo().performClick()
        rule.onNodeWithText("시작").performScrollTo().performClick()
        rule.onNodeWithText("22:00").performScrollTo().performClick()
        rule.onNodeWithText("조용한 시간").performScrollTo().performClick()
        assertEquals(listOf(QuietHours(true, 22, 8), QuietHours(false, 22, 8)), saved)
        rule.onNodeWithText("끝").assertDoesNotExist()
        rule.onNodeWithText("잠금 화면에서 알림 내용 숨기기").performScrollTo().performClick()
        assertTrue(lock.hideNotifications)
    }
}

private class MemoryDisplayStore : DisplayStore {
    private val values = mutableMapOf<String, String>()
    override fun get(key: String) = values[key]
    override fun put(key: String, value: String) {
        values[key] = value
    }
}

package kr.co.sandcorp.pickle

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.lifecycle.Lifecycle
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.protocol.ChatState
import kr.co.sandcorp.pickle.protocol.ConnectionState
import kr.co.sandcorp.pickle.ui.ChatHomeScreen
import kr.co.sandcorp.pickle.ui.askingNotificationOnFirstSend
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class NotificationAskTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun 화면이_열릴_때는_묻지_않고_처음_말을_보내는_순간_묻는다() {
        val sent = mutableListOf<String>()
        rule.setContent {
            PickleTheme {
                ChatHomeScreen("삐뺘", ChatState(connection = ConnectionState.Online, loaded = true), askingNotificationOnFirstSend { sent += it }, { _, _ -> }, {})
            }
        }
        rule.waitForIdle()
        assertNull(shadowOf(rule.activity).lastRequestedPermission)

        rule.onNodeWithContentDescription("메시지를 입력하세요").performTextInput("차 주문해 줘")
        rule.onNodeWithContentDescription("보내기").performClick()
        rule.waitForIdle()

        assertEquals(listOf("차 주문해 줘"), sent)
        assertEquals(listOf(android.Manifest.permission.POST_NOTIFICATIONS), shadowOf(rule.activity).lastRequestedPermission.requestedPermissions.toList())
    }

    private val permission = android.Manifest.permission.POST_NOTIFICATIONS
    private lateinit var send: (String) -> Unit

    private fun sendThenLeaveAndReturn(denied: Boolean): Boolean {
        rule.setContent { send = askingNotificationOnFirstSend {} }
        rule.runOnIdle { send("차 주문해 줘") }
        shadowOf(rule.activity.packageManager).setShouldShowRequestPermissionRationale(permission, denied)
        val first = shadowOf(rule.activity).lastRequestedPermission
        rule.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        rule.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        rule.waitForIdle()
        return shadowOf(rule.activity).lastRequestedPermission !== first
    }

    @Test
    fun 답하지_않고_나갔다_오면_한_번_더_묻고_그_뒤에는_묻지_않는다() {
        assertTrue(sendThenLeaveAndReturn(denied = false))
        val second = shadowOf(rule.activity).lastRequestedPermission
        rule.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        rule.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        rule.runOnIdle { send("하나 더") }
        assertSame(second, shadowOf(rule.activity).lastRequestedPermission)
    }

    @Test
    fun 거절한_사람에게는_돌아와도_묻지_않는다() {
        assertFalse(sendThenLeaveAndReturn(denied = true))
    }
}

package kr.co.sandcorp.pickle

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.protocol.ChatState
import kr.co.sandcorp.pickle.protocol.ConnectionState
import kr.co.sandcorp.pickle.ui.ChatHomeScreen
import kr.co.sandcorp.pickle.ui.askingNotificationOnFirstSend
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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
}

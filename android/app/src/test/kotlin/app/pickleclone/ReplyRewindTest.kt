package app.pickleclone

import org.robolectric.Shadows.shadowOf
import androidx.test.core.app.ApplicationProvider
import android.content.Intent
import android.app.Application
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.ReplyQuote
import app.pickleclone.ui.BubbleActions
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.LocalBubbleActions
import app.pickleclone.ui.RewindDialog
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 명세 18 §5: 말풍선 메뉴의 답장과 「이 말부터 지우기」. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ReplyRewindTest {
    @get:Rule
    val rule = createComposeRule()

    @Test
    fun 메뉴로_답장을_고르고_확인_창에서_지우며_안_되면_까닭을_보인다() {
        fun item(id: String, text: String, seq: Long, quote: ReplyQuote? = null) =
            ChatItem("m:$id", id, null, "user", "text", JsonObject(mapOf("text" to JsonPrimitive(text))), seq, replyTo = quote)
        val chat = ChatState(items = listOf(item("u1", "내일 회의", 1), item("u2", "그거 말야", 2, ReplyQuote("u0", null, "", deleted = true))), loaded = true)
        var replying by mutableStateOf<ReplyQuote?>(null)
        var rewinding by mutableStateOf<String?>(null)
        val rewound = mutableListOf<String>()
        rule.setContent {
            PickleTheme {
                val actions = BubbleActions(replying, { replying = ReplyQuote(it.messageId!!, it.seq, "고른 말") }, { replying = null }, { rewinding = it })
                CompositionLocalProvider(LocalBubbleActions provides actions) {
                    ChatHomeScreen("삐뺘", chat, {}, { _, _ -> }, {})
                }
                rewinding?.let { id ->
                    RewindDialog(id, {
                        rewound += it
                        ApiResult.Failure(409, null)
                    }) { rewinding = null }
                }
            }
        }
        rule.onNodeWithText("↩ 지운 메시지").assertExists()

        rule.onNodeWithText("내일 회의").performSemanticsAction(SemanticsActions.OnLongClick)
        rule.onNodeWithText("공유").performClick()
        rule.runOnIdle {
            val chooser = shadowOf(ApplicationProvider.getApplicationContext<Application>()).nextStartedActivity
            assertEquals("내일 회의", chooser.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)!!.getStringExtra(Intent.EXTRA_TEXT))
        }

        rule.onNodeWithText("내일 회의").performSemanticsAction(SemanticsActions.OnLongClick)
        rule.onNodeWithText("답장").performClick()
        rule.onNodeWithText("↩ 고른 말").assertExists()
        rule.onNodeWithContentDescription("답장 취소").performClick()
        rule.onNodeWithText("↩ 고른 말").assertDoesNotExist()

        rule.onNodeWithText("내일 회의").performSemanticsAction(SemanticsActions.OnLongClick)
        rule.onNodeWithText("이 말부터 지우기").performClick()
        rule.onNodeWithText("이 말부터 지울까요?").assertExists()
        rule.onNodeWithText("이 말부터 지우기").performClick()
        rule.waitForIdle()
        assertEquals(listOf("u1"), rewound)
        rule.onNodeWithText("끝나지 않은 일이 있어요").assertExists()
        rule.onNodeWithText("작업이 끝나거나 멈춘 뒤에 다시 지울 수 있어요").assertExists()
        rule.onAllNodesWithText("이 말부터 지울까요?").fetchSemanticsNodes().let { assertEquals(0, it.size) }
    }
}

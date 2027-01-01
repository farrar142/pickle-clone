package app.pickleclone

import app.pickleclone.ui.ArchiveActions
import app.pickleclone.protocol.Artifact
import app.pickleclone.protocol.ArchiveState
import android.app.Application
import android.content.ClipboardManager
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.test.core.app.ApplicationProvider
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.ReplyQuote
import app.pickleclone.ui.BubbleActions
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.LocalBubbleActions
import kotlinx.datetime.TimeZone
import kotlinx.datetime.toLocalDateTime
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import kotlin.time.Clock
import kotlin.time.Duration.Companion.days
import kotlin.time.Duration.Companion.minutes

/** 명세 21 §16.1: 반응, 복사, 답장 라벨, 시각과 날짜 구분선. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ChatBubbleTest {
    @get:Rule
    val rule = createComposeRule()

    private fun item(id: String, role: String, text: String, seq: Long, at: String = "", quote: ReplyQuote? = null, reactions: List<String> = emptyList()) =
        ChatItem(
            "m:$id", id, null, role, "text",
            JsonObject(mapOf("text" to JsonPrimitive(text), "reactions" to JsonArray(reactions.map(::JsonPrimitive)))),
            seq, createdAt = at, replyTo = quote,
        )

    private fun show(items: () -> List<ChatItem>, actions: BubbleActions = BubbleActions()) {
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalBubbleActions provides actions) {
                    ChatHomeScreen("삐뺘", ChatState(items = items(), loaded = true), {}, { _, _ -> }, {})
                }
            }
        }
    }

    private fun menu(text: String) = rule.onNodeWithText(text).performSemanticsAction(SemanticsActions.OnLongClick)

    @Test
    fun 반응을_메뉴와_전체_고르기로_달고_눌러서_뗀다() {
        var reactions by mutableStateOf(emptyList<String>())
        val sent = mutableListOf<Triple<String, String, Boolean>>()
        var fail = false
        show({ listOf(item("p1", "pickle", "다녀왔어요", 1, reactions = reactions)) }, BubbleActions(onReact = { id, emoji, on ->
            sent += Triple(id, emoji, on)
            if (!fail) reactions = if (on) reactions + emoji else reactions - emoji
            !fail
        }))

        menu("다녀왔어요")
        rule.onNodeWithText("👍").performClick()
        rule.onNodeWithContentDescription("👍 반응 빼기").performClick()
        rule.onNodeWithContentDescription("👍 반응 빼기").assertDoesNotExist()

        menu("다녀왔어요")
        rule.onNodeWithContentDescription("이모지 더 보기").performClick()
        rule.onNodeWithText("🎉").performScrollTo().performClick()
        rule.onNodeWithContentDescription("🎉 반응 빼기").assertExists()

        fail = true
        menu("다녀왔어요")
        rule.onNodeWithText("🎉").assertExists() // 방금 쓴 것이 메뉴 맨 앞에 남는다
        rule.onNodeWithText("😂").performClick()
        rule.onNodeWithText("반응을 남기지 못했어요").assertExists()
        assertEquals(listOf(Triple("p1", "👍", true), Triple("p1", "👍", false), Triple("p1", "🎉", true), Triple("p1", "😂", true)), sent)
    }

    @Test
    fun 복사하면_알리고_일부를_고를_창을_연다() {
        show({ listOf(item("u1", "user", "내일 회의는 세 시", 1)) })

        menu("내일 회의는 세 시")
        rule.onNodeWithText("복사").performClick()
        rule.onNodeWithText("복사했어요").assertExists()
        val clipboard = ApplicationProvider.getApplicationContext<Application>().getSystemService(ClipboardManager::class.java)
        assertEquals("내일 회의는 세 시", clipboard.primaryClip!!.getItemAt(0).text.toString())

        menu("내일 회의는 세 시")
        rule.onNodeWithText("글 선택").performClick()
        rule.onNodeWithText("닫기").performClick()
        rule.onNodeWithText("닫기").assertDoesNotExist()
    }

    @Test
    fun 누구에게_한_답장인지_보인다() {
        show({
            listOf(
                item("u1", "user", "세 시", 2, quote = ReplyQuote("p0", 1, "몇 시에 갈까요", role = "pickle")),
                item("u2", "user", "아니 네 시", 3, quote = ReplyQuote("u1", 2, "세 시쯤", role = "user")),
            )
        }, BubbleActions(pickleName = "삐뺘"))
        rule.onNodeWithText("삐뺘에게 답장").assertExists()
        rule.onNodeWithText("나에게 답장").assertExists()
    }

    @Test
    fun 지난해의_말은_연과_달로_나눈다() {
        val at = Clock.System.now() - 800.days
        val day = at.toLocalDateTime(TimeZone.currentSystemDefault()).date
        show({ listOf(item("a", "user", "재작년 말", 1, at = at.toString())) })
        rule.onNodeWithText("${day.year}년 ${day.month.ordinal + 1}월").assertExists()
    }

    @Test
    fun 오늘의_말은_몇_분_전과_오늘로_보인다() {
        val now = Clock.System.now()
        val at = now - 5.minutes
        show({ listOf(item("c", "pickle", "방금 답", 1, at = at.toString())) })
        rule.onNodeWithText("5분 전").assertExists()
        // 자정 직후에는 5분 전이 어제다.
        val zone = TimeZone.currentSystemDefault()
        rule.onNodeWithText(if (at.toLocalDateTime(zone).date == now.toLocalDateTime(zone).date) "오늘" else "어제").assertExists()
    }

    @Test
    fun 대화_정보에_상대와_대화에서_주고받은_파일만_모은다() {
        var refreshed = 0
        val shown = mutableListOf<String>()
        val archive = ArchiveState(items = listOf(Artifact("a1", name = "보낸 표.csv", mime = "text/csv", messageSeq = 3), Artifact("a2", name = "올리지 않은 글.md")), loaded = true)
        rule.setContent {
            PickleTheme {
                ChatHomeScreen("삐뺘", ChatState(loaded = true), {}, { _, _ -> }, {}, archive = archive, archiveActions = ArchiveActions(onRefresh = { refreshed++ }, onOpen = { id, _ -> shown += id }))
            }
        }
        rule.onNodeWithContentDescription("대화 정보").performClick()
        rule.onNodeWithText("파일·사진").assertExists()
        rule.onNodeWithText("보낸 표.csv").performClick()
        rule.onNodeWithText("올리지 않은 글.md").assertDoesNotExist()
        assertEquals(1, refreshed)
        assertEquals(listOf("a1"), shown)
        rule.onNodeWithContentDescription("뒤로").performClick()
        rule.onNodeWithText("파일·사진").assertDoesNotExist()
    }
}

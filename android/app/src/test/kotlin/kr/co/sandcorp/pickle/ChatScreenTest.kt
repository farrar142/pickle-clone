package kr.co.sandcorp.pickle

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.protocol.ChatItem
import kr.co.sandcorp.pickle.protocol.ChatState
import kr.co.sandcorp.pickle.protocol.ConnectionState
import kr.co.sandcorp.pickle.ui.ChatHomeScreen

@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ChatScreenTest {
    @get:Rule
    val rule = createComposeRule()

    private fun text(id: String, role: String, body: String, pending: Boolean = false) =
        ChatItem("m:$id", id, null, role, "text", JsonObject(mapOf("text" to JsonPrimitive(body))), null, pending)

    private fun choice(id: String, selected: String? = null): ChatItem {
        val opts = JsonArray(
            listOf("a" to "항상 물어봐요", "b" to "되돌릴 수 없는 일만 물어봐요", "c" to "필요할 때만 물어봐요").map { (i, t) ->
                JsonObject(mapOf("id" to JsonPrimitive(i), "title" to JsonPrimitive(t), "description" to JsonPrimitive("설명 $i")))
            },
        )
        val body = buildMap<String, kotlinx.serialization.json.JsonElement> {
            put("text", JsonPrimitive("어디까지 맡길까요?"))
            put("options", opts)
            if (selected != null) put("selected", JsonPrimitive(selected))
        }
        return ChatItem("m:$id", id, null, "pickle", "choice", JsonObject(body), 1)
    }

    private fun show(
        state: ChatState,
        sent: MutableList<String> = mutableListOf(),
        chosen: MutableList<Pair<String, String>> = mutableListOf(),
    ) = rule.setContent {
        PickleTheme { ChatHomeScreen("삐뺘", state, { sent += it }, { m, c -> chosen += m to c }, {}) }
    }

    @Test
    fun 헤더에_피클_이름과_상태_줄() {
        show(ChatState(status = "생각 중...", connection = ConnectionState.Online, loaded = true))
        rule.onNodeWithText("삐뺘").assertExists()
        rule.onNodeWithText("생각 중...").assertExists()
    }

    @Test
    fun 상태가_바뀌면_줄이_바뀌고_없으면_사라진다() {
        var state by mutableStateOf(ChatState(status = "생각 중...", connection = ConnectionState.Online, loaded = true))
        rule.setContent { PickleTheme { ChatHomeScreen("삐뺘", state, {}, { _, _ -> }, {}) } }
        rule.onNodeWithText("생각 중...").assertExists()
        state = state.copy(status = "입력 중…")
        rule.onNodeWithText("입력 중…").assertExists()
        state = state.copy(status = null)
        rule.onAllNodes(hasText("입력 중…")).assertCountEquals(0)
    }

    @Test
    fun 말풍선과_3택_카드가_보이고_고르면_알린다() {
        val chosen = mutableListOf<Pair<String, String>>()
        show(ChatState(items = listOf(text("t1", "pickle", "안녕하세요"), choice("ch1")), connection = ConnectionState.Online, loaded = true), chosen = chosen)
        rule.onNodeWithText("안녕하세요").assertExists()
        rule.onNodeWithText("어디까지 맡길까요?").assertExists()
        rule.onNodeWithText("필요할 때만 물어봐요").performScrollTo().performClick()
        assertEquals(listOf("ch1" to "c"), chosen)
    }

    @Test
    fun 이미_고른_카드는_다시_알리지_않는다() {
        val chosen = mutableListOf<Pair<String, String>>()
        show(ChatState(items = listOf(choice("ch1", selected = "b")), connection = ConnectionState.Online, loaded = true), chosen = chosen)
        rule.onNodeWithText("항상 물어봐요").performClick()
        assertEquals(emptyList<Pair<String, String>>(), chosen)
    }

    @Test
    fun 입력하고_보내면_글이_전달되고_입력칸이_비워진다() {
        val sent = mutableListOf<String>()
        show(ChatState(connection = ConnectionState.Online, loaded = true), sent = sent)
        rule.onNodeWithContentDescription("메시지를 입력하세요").performTextInput("안녕")
        rule.onNodeWithContentDescription("보내기").performClick()
        assertEquals(listOf("안녕"), sent)
        rule.onNodeWithText("메시지를 입력하세요").assertExists()
    }

    @Test
    fun 빈_입력은_보내지_않는다() {
        val sent = mutableListOf<String>()
        show(ChatState(connection = ConnectionState.Online, loaded = true), sent = sent)
        rule.onNodeWithContentDescription("보내기").performClick()
        assertEquals(emptyList<String>(), sent)
    }

    @Test
    fun 탭_다섯과_보관함_빈_화면() {
        show(ChatState(connection = ConnectionState.Online, loaded = true))
        listOf("채팅", "둘러보기", "연락처", "보관함", "나의 피클").forEach { rule.onNodeWithText(it).assertExists() }
        rule.onNodeWithText("보관함").performClick()
        rule.onNodeWithText("아티팩트").assertExists()
        rule.onNodeWithText("아직 생성한 문서가 없어요").assertExists()
        rule.onNodeWithText("미디어").performClick()
        rule.onNodeWithText("아직 생성한 미디어가 없어요").assertExists()
        rule.onNodeWithText("둘러보기").performClick()
        rule.onNodeWithText("준비 중이에요").assertExists()
    }
}

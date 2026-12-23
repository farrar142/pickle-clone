package kr.co.sandcorp.pickle

import android.app.Application
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kr.co.sandcorp.pickle.call.CallBackend
import kr.co.sandcorp.pickle.call.CallController
import kr.co.sandcorp.pickle.call.CallForeground
import kr.co.sandcorp.pickle.call.CallTransport
import kr.co.sandcorp.pickle.call.TransportEvent
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.CallAvailability
import kr.co.sandcorp.pickle.protocol.CallJoin
import kr.co.sandcorp.pickle.protocol.ChatItem
import kr.co.sandcorp.pickle.protocol.ChatState
import kr.co.sandcorp.pickle.protocol.ConnectionState
import kr.co.sandcorp.pickle.ui.ChatHomeScreen
import kr.co.sandcorp.pickle.ui.call.CallEntry
import kr.co.sandcorp.pickle.ui.call.LocalCall
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** 채팅에 이은 통화: 버튼, 접은 카드, 말풍선 묶음. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class ChatCallTest {
    @get:Rule
    val rule = createComposeRule()

    private val ended = mutableListOf<Pair<String, String>>()
    private val sent = mutableListOf<String>()

    private val calls = CallController(
        CoroutineScope(Dispatchers.Unconfined),
        object : CallBackend {
            override suspend fun create(): ApiResult<CallJoin> = ApiResult.Ok(CallJoin("c1", "ws://lk", "t"))

            override suspend fun end(callId: String, reason: String) {
                ended += callId to reason
            }
        },
        {
            object : CallTransport {
                override suspend fun connect(url: String, token: String, onEvent: (TransportEvent) -> Unit) = onEvent(TransportEvent.AgentJoined)

                override suspend fun setMuted(muted: Boolean) {}

                override fun setSpeaker(on: Boolean) {}

                override fun close() {}
            }
        },
        object : CallForeground {
            override fun start(pickleName: String) {}

            override fun stop() {}
        },
        emptyFlow(),
        now = { 0 },
    )

    @Before
    fun 마이크를_허용한다() {
        shadowOf(ApplicationProvider.getApplicationContext<Application>()).grantPermissions(android.Manifest.permission.RECORD_AUDIO, android.Manifest.permission.POST_NOTIFICATIONS)
    }

    private fun show(enabled: Boolean?, items: List<ChatItem> = emptyList()) = rule.setContent {
        val entry = CallEntry(calls, now = { 65_000 }) { enabled?.let { CallAvailability(it) } }
        PickleTheme {
            CompositionLocalProvider(LocalCall provides entry) {
                ChatHomeScreen("삐뺘", ChatState(items = items, connection = ConnectionState.Online, loaded = true), { sent += it }, { _, _ -> }, {})
            }
        }
    }

    @Test
    fun 비어_있으면_통화_버튼이고_글을_쓰면_보내기다() {
        show(enabled = true)
        rule.onNodeWithContentDescription("통화").assertExists()
        rule.onNodeWithContentDescription("보내기").assertDoesNotExist()
        rule.onNodeWithContentDescription("메시지를 입력하세요").performTextInput("안녕")
        rule.onNodeWithContentDescription("통화").assertDoesNotExist()
        rule.onNodeWithContentDescription("보내기").performClick()
        rule.runOnIdle { assertEquals(listOf("안녕"), sent) }
    }

    @Test
    fun 서버에_통화가_꺼져_있으면_보내기_그대로다() {
        show(enabled = false)
        rule.onNodeWithContentDescription("보내기").assertExists()
        rule.onNodeWithContentDescription("통화").assertDoesNotExist()
    }

    @Test
    fun 서버에_닿지_못하면_보내기_그대로다() {
        show(enabled = null)
        rule.onNodeWithContentDescription("보내기").assertExists()
        rule.onNodeWithContentDescription("통화").assertDoesNotExist()
    }

    @Test
    fun 통화_버튼을_누르고_접으면_채팅_위에_카드가_남는다() {
        show(enabled = true)
        rule.onNodeWithContentDescription("통화").performClick()
        rule.runOnIdle { calls.collapse() }
        rule.onNodeWithText("1:05").assertExists()
        rule.onNodeWithContentDescription("음소거").performClick()
        rule.runOnIdle { assertEquals(true, calls.state.value!!.muted) }
        rule.onNodeWithText("1:05").performClick()
        rule.runOnIdle { assertEquals(false, calls.state.value!!.collapsed) }
        rule.runOnIdle { calls.collapse() }
        rule.onNodeWithContentDescription("종료").performClick()
        rule.onNodeWithText("1:05").assertDoesNotExist()
        rule.runOnIdle { assertEquals(listOf("c1" to "user"), ended) }
    }

    @Test
    fun 아래_탭을_바꾸면_통화가_끝난다() {
        show(enabled = true)
        rule.onNodeWithContentDescription("통화").performClick()
        rule.runOnIdle { calls.collapse() }
        rule.onNodeWithText("둘러보기").performClick()
        rule.runOnIdle {
            assertNull(calls.state.value)
            assertEquals(listOf("c1" to "user"), ended)
        }
    }

    @Test
    fun 한_통화의_말풍선은_한_머리_아래_묶인다() {
        fun item(id: String, role: String, text: String, callId: String?, at: String) = ChatItem(
            "m:$id", id, null, role, "text",
            JsonObject(buildMap {
                put("text", JsonPrimitive(text))
                if (callId != null) put("voice", JsonObject(mapOf("callId" to JsonPrimitive(callId))))
            }),
            null, createdAt = at,
        )
        show(
            enabled = false,
            items = listOf(
                item("1", "user", "여보세요", "c9", "2026-12-23T10:00:00.000Z"),
                item("2", "user", "친 말", null, "2026-12-23T10:01:00.000Z"),
                item("3", "pickle", "네", "c9", "2026-12-23T10:02:10.000Z"),
            ),
        )
        rule.onNodeWithText("통화").assertExists()
    }

    private fun marker(callId: String, seconds: Int) = ChatItem(
        "m:end-$callId", "end-$callId", null, "pickle", "text",
        JsonObject(mapOf("voice" to JsonObject(mapOf("callId" to JsonPrimitive(callId))), "callSeconds" to JsonPrimitive(seconds))),
        null, createdAt = "2026-12-23T10:00:00.000Z",
    )

    @Test
    fun 말_없이_끝난_통화도_한_줄이_남는다() {
        show(enabled = false, items = listOf(marker("c9", 13)))
        rule.onNodeWithText("통화 · 13초").assertExists()
    }

    @Test
    fun 일_분부터는_분으로_적는다() {
        show(enabled = false, items = listOf(marker("c9", 60), marker("c8", 59), marker("c7", 0)))
        rule.onNodeWithText("통화 · 1분").assertExists()
        rule.onNodeWithText("통화 · 59초").assertExists()
        rule.onNodeWithText("통화 · 1초").assertExists()
    }

    @Test
    fun 말이_있는_통화는_머리가_하나이고_통화_길이를_쓴다() {
        val said = ChatItem(
            "m:1", "1", null, "user", "text",
            JsonObject(mapOf("text" to JsonPrimitive("여보세요"), "voice" to JsonObject(mapOf("callId" to JsonPrimitive("c9"))))),
            null, createdAt = "2026-12-23T09:59:50.000Z",
        )
        show(enabled = false, items = listOf(said, marker("c9", 150)))
        rule.onAllNodesWithText("통화 · 3분").assertCountEquals(1)
    }
}

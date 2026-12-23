package kr.co.sandcorp.pickle

import org.robolectric.Shadows.shadowOf
import androidx.test.core.app.ApplicationProvider
import android.app.Application
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kr.co.sandcorp.pickle.call.CallBackend
import kr.co.sandcorp.pickle.call.CallController
import kr.co.sandcorp.pickle.call.CallForeground
import kr.co.sandcorp.pickle.call.CallTransport
import kr.co.sandcorp.pickle.call.TransportEvent
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.protocol.ApiErrorBody
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.CallJoin
import kr.co.sandcorp.pickle.protocol.ServerEvent
import kr.co.sandcorp.pickle.ui.call.CallHost
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 가짜 전송으로 보는 통화 화면의 상태. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class CallTest {
    @get:Rule
    val rule = createComposeRule()

    private class FakeTransport : CallTransport {
        var onEvent: (TransportEvent) -> Unit = {}
        var isMuted = false
        var onSpeaker = false
        var closed = false

        override suspend fun connect(url: String, token: String, onEvent: (TransportEvent) -> Unit) {
            this.onEvent = onEvent
        }

        override suspend fun setMuted(muted: Boolean) {
            isMuted = muted
        }

        override fun setSpeaker(on: Boolean) {
            onSpeaker = on
        }

        override fun close() {
            closed = true
        }
    }

    private var created: ApiResult<CallJoin> = ApiResult.Ok(CallJoin("c1", "ws://lk", "t"))
    private var gate: CompletableDeferred<Unit>? = null
    private val ended = mutableListOf<Pair<String, String>>()
    private val service = mutableListOf<String>()
    private val transport = FakeTransport()
    private val events = MutableSharedFlow<ServerEvent.Proactive>(extraBufferCapacity = 4)

    private val calls = CallController(
        CoroutineScope(Dispatchers.Unconfined),
        object : CallBackend {
            override suspend fun create(): ApiResult<CallJoin> {
                gate?.await()
                return created
            }

            override suspend fun end(callId: String, reason: String) {
                ended += callId to reason
            }
        },
        { transport },
        object : CallForeground {
            override fun start(pickleName: String) {
                service += "start"
            }

            override fun stop() {
                service += "stop"
            }
        },
        events,
        now = { 65_000 },
    )

    private fun show() {
        rule.setContent { PickleTheme { CallHost(calls, now = { 130_000 }) } }
    }

    private fun send(event: TransportEvent) = rule.runOnIdle { transport.onEvent(event) }

    private fun serverEnded(reason: String, callId: String = "c1") = rule.runOnIdle {
        events.tryEmit(
            ServerEvent.Proactive(
                1,
                "call.changed",
                buildJsonObject {
                    put("callId", callId)
                    put("status", "ended")
                    put("endReason", reason)
                },
            ),
        )
    }

    @Test
    fun 연결_중에서_시간으로_바뀌고_끊기면_다시_연결_중() {
        calls.start("삐뺘")
        show()
        rule.onNodeWithText("삐뺘").assertExists()
        rule.onNodeWithText("연결 중").assertExists()
        send(TransportEvent.AgentJoined)
        rule.onNodeWithText("1:05").assertExists()
        send(TransportEvent.Reconnecting)
        rule.onNodeWithText("다시 연결 중").assertExists()
        send(TransportEvent.Reconnected)
        rule.onNodeWithText("1:05").assertExists()
        assertEquals(listOf("start"), service)
    }

    @Test
    fun 스피커와_음소거를_켜고_끄고_종료하면_닫힌다() {
        calls.start("삐뺘")
        show()
        rule.onNodeWithContentDescription("스피커").assertIsNotSelected().performClick()
        rule.onNodeWithContentDescription("스피커").assertIsSelected()
        rule.onNodeWithContentDescription("음소거").performClick()
        rule.runOnIdle { assertTrue(transport.onSpeaker && transport.isMuted) }
        rule.onNodeWithContentDescription("종료").performClick()
        rule.onNodeWithText("삐뺘").assertDoesNotExist()
        rule.runOnIdle {
            assertTrue(transport.closed)
            assertEquals(listOf("c1" to "user"), ended)
            assertEquals(listOf("start", "stop"), service)
        }
    }

    @Test
    fun 접으면_화면만_내려가고_통화는_남는다() {
        calls.start("삐뺘")
        show()
        rule.onNodeWithText("접기").performClick()
        rule.onNodeWithText("삐뺘").assertDoesNotExist()
        rule.runOnIdle {
            assertTrue(calls.state.value!!.collapsed)
            assertTrue(ended.isEmpty() && !transport.closed)
            calls.start("삐뺘")
        }
        rule.onNodeWithText("삐뺘").assertExists()
    }

    @Test
    fun 전화가_오면_끝내고_까닭을_띄운다() {
        calls.start("삐뺘")
        show()
        send(TransportEvent.FocusLost)
        rule.onNodeWithText("전화가 와서 통화를 끝냈어요").assertExists()
        rule.runOnIdle { assertEquals(listOf("c1" to "phone"), ended) }
        rule.onNodeWithText("닫기").performClick()
        rule.runOnIdle { assertNull(calls.state.value) }
    }

    @Test
    fun 서버가_끝낸_까닭을_띄운다() {
        calls.start("삐뺘")
        show()
        serverEnded("max_length", callId = "other")
        rule.onNodeWithText("연결 중").assertExists()
        // 방이 먼저 지워지고 이벤트가 뒤에 온다.
        send(TransportEvent.Disconnected)
        rule.onNodeWithText("통화가 끝났어요").assertExists()
        serverEnded("silence")
        rule.onNodeWithText("말씀이 없어 통화를 끝냈어요").assertExists()
    }

    @Test
    fun 다른_통화가_있으면_그_까닭을_띄우고_서비스를_내린다() {
        created = ApiResult.Failure(409, ApiErrorBody("calls_busy"))
        calls.start("삐뺘")
        show()
        rule.onNodeWithText("지금은 통화 자리가 다 찼어요. 잠시 뒤에 다시 걸어 주세요").assertExists()
        rule.runOnIdle { assertEquals(listOf("start", "stop"), service) }
    }

    @Test
    fun 만드는_동안_끝내면_만든_통화를_닫는다() {
        val wait = CompletableDeferred<Unit>().also { gate = it }
        calls.start("삐뺘")
        calls.end()
        wait.complete(Unit)
        assertNull(calls.state.value)
        assertEquals(listOf("c1" to "user"), ended)
    }

    @Test
    fun 권한을_거절하면_안내한다() {
        calls.permissionDenied("삐뺘")
        show()
        rule.onNodeWithText("마이크를 허용해야 통화할 수 있어요").assertExists()
        rule.onNodeWithText("설정 열기").assertDoesNotExist()
        rule.runOnIdle { assertTrue(service.isEmpty()) }
    }

    @Test
    fun 권한_창이_더_뜨지_않으면_설정_단추를_함께_보인다() {
        calls.permissionDenied("삐뺘", blocked = true)
        show()
        rule.onNodeWithText("마이크를 허용해야 통화할 수 있어요").assertExists()
        rule.onNodeWithText("닫기").assertExists()
        rule.onNodeWithText("설정 열기").performClick()
        rule.runOnIdle {
            val opened = shadowOf(ApplicationProvider.getApplicationContext<Application>()).nextStartedActivity
            assertEquals(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, opened.action)
        }
    }
}

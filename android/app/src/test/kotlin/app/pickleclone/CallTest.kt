package app.pickleclone

import org.robolectric.Shadows.shadowOf
import androidx.test.core.app.ApplicationProvider
import android.app.Application
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import app.pickleclone.call.CallBackend
import app.pickleclone.call.CallController
import app.pickleclone.call.CallForeground
import app.pickleclone.call.CallTransport
import app.pickleclone.call.TransportEvent
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ApiErrorBody
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.CallJoin
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.ui.call.CallEntry
import app.pickleclone.ui.call.CallHost
import app.pickleclone.ui.call.CollapsedCallCard
import app.pickleclone.ui.call.LocalCall
import androidx.compose.runtime.CompositionLocalProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
        var failConnect = false

        override suspend fun connect(url: String, token: String, onEvent: (TransportEvent) -> Unit) {
            this.onEvent = onEvent
            if (failConnect) throw IllegalStateException("마이크를 켜지 못했다")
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
        rule.onNodeWithText("스피커").assertIsOff().performClick()
        rule.onNodeWithText("스피커").assertIsOn()
        rule.onNodeWithText("음소거").performClick()
        rule.runOnIdle { assertTrue(transport.onSpeaker && transport.isMuted) }
        rule.onNodeWithText("끊기").performClick()
        rule.onNodeWithText("삐뺘").assertDoesNotExist()
        rule.runOnIdle {
            assertTrue(transport.closed)
            // 상대가 들어오기 전에 끊었다.
            assertEquals(listOf("c1" to "not_joined"), ended)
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
    fun 접은_카드는_펼치기_단추로_다시_연다() {
        calls.start("삐뺘")
        rule.setContent { PickleTheme { CompositionLocalProvider(LocalCall provides CallEntry(calls, now = { 130_000 }) { null }) { CollapsedCallCard() } } }
        rule.runOnIdle { calls.collapse() }
        rule.onNodeWithText("펼치기").performClick()
        rule.runOnIdle { assertFalse(calls.state.value!!.collapsed) }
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
        send(TransportEvent.AgentJoined)
        send(TransportEvent.Disconnected)
        rule.onNodeWithText("통화가 끝났어요").assertExists()
        serverEnded("silence")
        rule.onNodeWithText("말씀이 없어 통화를 끝냈어요").assertExists()
    }

    @Test
    fun 연결에_실패하면_스스로_닫은_이벤트가_와도_안내가_남는다() {
        transport.failConnect = true
        calls.start("삐뺘")
        show()
        rule.onNodeWithText("통화를 연결하지 못했어요").assertExists()
        rule.runOnIdle { assertEquals(listOf("c1" to "not_joined"), ended) }
        serverEnded("user")
        rule.onNodeWithText("통화를 연결하지 못했어요").assertExists()
    }

    @Test
    fun 상대가_들어오기_전에_방에서_끊기면_연결하지_못한_통화다() {
        calls.start("삐뺘")
        show()
        send(TransportEvent.Disconnected)
        rule.onNodeWithText("통화를 연결하지 못했어요").assertExists()
        rule.runOnIdle { assertEquals(listOf("c1" to "not_joined"), ended) }
    }

    @Test
    fun 끝난_까닭은_몇_초_뒤_걷힌다() {
        rule.mainClock.autoAdvance = false
        calls.start("삐뺘")
        show()
        send(TransportEvent.FocusLost)
        rule.mainClock.advanceTimeBy(1_000)
        rule.onNodeWithText("전화가 와서 통화를 끝냈어요").assertExists()
        rule.mainClock.advanceTimeBy(6_000)
        rule.onNodeWithText("전화가 와서 통화를 끝냈어요").assertDoesNotExist()
    }

    @Test
    fun 설정으로_보내는_안내는_남는다() {
        rule.mainClock.autoAdvance = false
        calls.permissionDenied("삐뺘", blocked = true)
        show()
        rule.mainClock.advanceTimeBy(20_000)
        rule.onNodeWithText("설정 열기").assertExists()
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
        assertEquals(listOf("c1" to "not_joined"), ended)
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

package app.pickleclone

import androidx.compose.ui.test.junit4.v2.createComposeRule
import app.pickleclone.call.CallBackend
import app.pickleclone.call.CallController
import app.pickleclone.call.CallForeground
import app.pickleclone.call.CallTransport
import app.pickleclone.call.TransportEvent
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.CallJoin
import app.pickleclone.ui.DisplayStore
import app.pickleclone.ui.ReviewAfterCall
import app.pickleclone.ui.StoreReview
import app.pickleclone.ui.call.CallEntry
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.emptyFlow
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 통화가 끝난 뒤의 평가 요청(명세 21 §16.22). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ReviewAfterCallTest {
    @get:Rule
    val rule = createComposeRule()

    private var clock = 1_000L
    private var joins = true
    private var enabled = true
    private var shown = 0

    private val calls = CallController(
        CoroutineScope(Dispatchers.Unconfined),
        object : CallBackend {
            override suspend fun create(): ApiResult<CallJoin> = ApiResult.Ok(CallJoin("c1", "ws://lk", "t"))

            override suspend fun end(callId: String, reason: String) {}
        },
        {
            object : CallTransport {
                override suspend fun connect(url: String, token: String, onEvent: (TransportEvent) -> Unit) {
                    if (joins) onEvent(TransportEvent.AgentJoined)
                }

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
        now = { clock },
    )

    private val review = StoreReview(
        object : DisplayStore {
            private val values = mutableMapOf<String, String>()

            override fun get(key: String) = values[key]

            override fun put(key: String, value: String) {
                values[key] = value
            }
        },
    ) { shown++ }

    private fun call(milliseconds: Long) {
        rule.setContent { ReviewAfterCall(CallEntry(calls, now = { clock }) { null }, review, "1") { enabled } }
        rule.runOnIdle { calls.start("삐뺘") }
        rule.runOnIdle {
            clock += milliseconds
            calls.end()
        }
        rule.waitForIdle()
    }

    @Test
    fun `정상으로 끝난 통화 뒤에 요청한다`() {
        call(60_000)
        assertEquals(1, shown)
    }

    @Test
    fun `바로 끊은 통화 뒤에는 요청하지 않는다`() {
        call(2_000)
        assertEquals(0, shown)
    }

    @Test
    fun `연결되지 않은 통화 뒤에는 요청하지 않는다`() {
        joins = false
        call(60_000)
        assertEquals(0, shown)
    }

    @Test
    fun `서버가 끄면 요청하지 않는다`() {
        enabled = false
        call(60_000)
        assertEquals(0, shown)
    }
}

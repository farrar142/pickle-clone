package app.pickleclone.call

import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.CallJoin
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

private class FakeDevice : SystemCallDevice {
    val log = mutableListOf<String>()
    lateinit var listener: SystemCallListener

    override fun start(name: String, listener: SystemCallListener) {
        this.listener = listener
        log += "start $name"
    }

    override fun connected() {
        log += "connected"
    }

    override fun setMuted(muted: Boolean) {
        log += "muted $muted"
    }

    override fun end() {
        log += "end"
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class SystemCallForegroundTest {
    private val device = FakeDevice()
    private val ended = mutableListOf<String>()
    private val muted = mutableListOf<Boolean>()
    private lateinit var emit: (TransportEvent) -> Unit

    private fun TestScope.calls(): CallController {
        lateinit var calls: CallController
        calls = CallController(
            backgroundScope,
            object : CallBackend {
                override suspend fun create(): ApiResult<CallJoin> = ApiResult.Ok(CallJoin("c1", "ws://lk", "t"))

                override suspend fun end(callId: String, reason: String) {
                    ended += reason
                }
            },
            {
                object : CallTransport {
                    override suspend fun connect(url: String, token: String, onEvent: (TransportEvent) -> Unit) {
                        emit = onEvent
                    }

                    override suspend fun setMuted(muted: Boolean) {
                        this@SystemCallForegroundTest.muted += muted
                    }

                    override fun setSpeaker(on: Boolean) {}

                    override fun close() {}
                }
            },
            SystemCallForeground(device) { calls },
            emptyFlow(),
        ) { 0L }
        return calls
    }

    private fun TestScope.active(): CallController {
        val calls = calls()
        calls.start("피클")
        runCurrent()
        emit(TransportEvent.AgentJoined)
        runCurrent()
        return calls
    }

    @Test
    fun `통화를 시스템에 올리고 이어지면 알린 뒤 끊으면 내린다`() = runTest {
        val calls = active()
        emit(TransportEvent.Reconnected)
        runCurrent()
        calls.end()
        assertEquals(listOf("start 피클", "connected", "end"), device.log)
    }

    @Test
    fun `앱의 음소거와 시스템의 음소거가 서로 따라간다`() = runTest {
        val calls = active()
        calls.toggleMute()
        device.listener.muted(true)
        device.listener.muted(false)
        runCurrent()
        assertEquals(false, calls.state.value?.muted)
        assertEquals(listOf(true, false), muted)
        assertEquals(listOf("muted true", "muted false"), device.log.filter { it.startsWith("muted") })
    }

    @Test
    fun `시스템에서 끊으면 사용자가 끊은 통화다`() = runTest {
        val calls = active()
        device.listener.ended(otherCall = false)
        runCurrent()
        assertEquals(listOf(CallController.REASON_USER), ended)
        assertNull(calls.state.value)
    }

    @Test
    fun `다른 전화가 가져가면 전화로 끝난 통화다`() = runTest {
        val calls = active()
        device.listener.ended(otherCall = true)
        runCurrent()
        assertEquals(listOf(CallController.REASON_PHONE), ended)
        assertEquals(CallNotice.Phone, calls.state.value?.notice)
    }
}

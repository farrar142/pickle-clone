package app.pickleclone.call

import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.CallJoin
import app.pickleclone.protocol.ServerEvent
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

private class FakeEngine : CallEngine {
    val log = mutableListOf<String>()
    var listener: CallEngineListener? = null
    var connectFailure: String? = null
    var microphoneFailure: String? = null

    /** 방에 들어가는 답을 미룬다. */
    var holdConnect = false
    var connecting: CallEngineResult? = null

    override var hasParticipant = true

    override fun connect(url: String, token: String, listener: CallEngineListener, done: CallEngineResult) {
        log += "connect"
        this.listener = listener
        if (holdConnect) connecting = done else answer(done, connectFailure)
    }

    override fun setMicrophone(on: Boolean, done: CallEngineResult) {
        log += "mic $on"
        answer(done, microphoneFailure)
    }

    override fun setSpeaker(on: Boolean) {
        log += "speaker $on"
    }

    override fun close() {
        log += "close"
    }

    private fun answer(done: CallEngineResult, failure: String?) = if (failure == null) done.succeeded() else done.failed(failure)
}

@OptIn(ExperimentalCoroutinesApi::class)
class EngineCallTransportTest {
    private val engine = FakeEngine()
    private val events = mutableListOf<TransportEvent>()

    private fun transport(openMic: Boolean = true, allowed: Boolean = true) = EngineCallTransport(engine, openMic) { allowed }

    private suspend fun EngineCallTransport.join() = connect("wss://call.example.test", "token") { events += it }

    @Test
    fun `들어가서 마이크를 켠 뒤 참가자를 알린다`() = runTest {
        transport().join()
        assertEquals(listOf("speaker false", "connect", "mic true"), engine.log)
        assertEquals(listOf(TransportEvent.AgentJoined), events)
    }

    @Test
    fun `연습 전화는 마이크를 끈 채로 들어가고 권한을 보지 않는다`() = runTest {
        val transport = transport(openMic = false, allowed = false)
        transport.join()
        assertEquals(listOf("speaker false", "connect"), engine.log)
        transport.setMuted(false)
        assertEquals("mic true", engine.log.last())
    }

    @Test
    fun `마이크 권한이 없으면 들어가지 않는다`() = runTest {
        assertFailsWith<CallTransportException> { transport(allowed = false).join() }
        assertEquals(emptyList(), engine.log)
    }

    @Test
    fun `들어가지 못하면 던지고 마이크를 켜지 않는다`() = runTest {
        engine.connectFailure = "no route"
        assertFailsWith<CallTransportException> { transport().join() }
        assertEquals(listOf("speaker false", "connect"), engine.log)
    }

    @Test
    fun `엔진의 일을 통화 사건으로 옮긴다`() = runTest {
        engine.hasParticipant = false
        transport().join()
        engine.listener!!.run {
            participantJoined()
            reconnecting()
            reconnected()
            interrupted()
            disconnected()
        }
        assertEquals(
            listOf(
                TransportEvent.AgentJoined,
                TransportEvent.Reconnecting,
                TransportEvent.Reconnected,
                TransportEvent.FocusLost,
                TransportEvent.Disconnected,
            ),
            events,
        )
    }

    @Test
    fun `들어가는 중에 닫으면 마이크를 켜지 않고 끝난다`() = runTest {
        engine.holdConnect = true
        val transport = transport()
        val joining = async { transport.join() }
        runCurrent()
        transport.close()
        transport.close()
        joining.await()
        engine.connecting!!.failed("cancelled")
        engine.listener!!.disconnected()
        assertEquals(listOf("speaker false", "connect", "close"), engine.log)
        assertEquals(emptyList(), events)
    }

    @Test
    fun `마이크를 바꾸지 못하면 끊긴 것으로 알린다`() = runTest {
        val transport = transport()
        transport.join()
        engine.microphoneFailure = "device"
        transport.setMuted(true)
        assertEquals(TransportEvent.Disconnected, events.last())
    }

    @Test
    fun `전화가 오면 통화를 phone 으로 끝내고 엔진을 닫는다`() = runTest {
        val ended = CompletableDeferred<String>()
        val controller = controller(ended)
        controller.start("피클")
        runCurrent()
        assertEquals(CallPhase.Active, controller.state.value?.phase)
        engine.listener!!.interrupted()
        runCurrent()
        assertEquals(CallNotice.Phone, controller.state.value?.notice)
        assertEquals("phone", ended.await())
        assertEquals("close", engine.log.last())
    }

    @Test
    fun `다시 잇는 동안과 끊긴 까닭`() = runTest {
        val controller = controller(CompletableDeferred())
        controller.start("피클")
        runCurrent()
        engine.listener!!.reconnecting()
        runCurrent()
        assertEquals(CallPhase.Reconnecting, controller.state.value?.phase)
        engine.listener!!.disconnected()
        runCurrent()
        assertEquals(CallNotice.Lost, controller.state.value?.notice)
    }

    @Test
    fun `종료하면 엔진을 닫는다`() = runTest {
        val controller = controller(CompletableDeferred())
        controller.start("피클")
        runCurrent()
        controller.end()
        assertNull(controller.state.value)
        assertEquals("close", engine.log.last())
    }

    private fun TestScope.controller(ended: CompletableDeferred<String>) = CallController(
        backgroundScope,
        object : CallBackend {
            override suspend fun create(): ApiResult<CallJoin> = ApiResult.Ok(CallJoin("call-1", "wss://call.example.test", "token"))

            override suspend fun end(callId: String, reason: String) {
                ended.complete(reason)
            }
        },
        { transport() },
        object : CallForeground {
            override fun start(pickleName: String) = Unit

            override fun stop() = Unit
        },
        emptyFlow<ServerEvent.Proactive>(),
    ) { 0L }
}

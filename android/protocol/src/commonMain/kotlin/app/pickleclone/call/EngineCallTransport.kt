@file:OptIn(ExperimentalObjCName::class)

package app.pickleclone.call

import kotlin.concurrent.Volatile
import kotlin.experimental.ExperimentalObjCName
import kotlin.native.ObjCName
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred

/** 플랫폼의 통화 SDK. 판정하지 않고 시킨 일과 일어난 일만 나른다(아이폰은 Swift 가 구현한다). 통화마다 새로 만든다. */
@ObjCName("CallEngine", exact = true)
interface CallEngine {
    /** 방에 다른 참가자가 있다. */
    val hasParticipant: Boolean

    /** 방에 들어간다. 마이크는 끈 채다. 끝나면 [done] 을 한 번 부른다. */
    fun connect(url: String, token: String, listener: CallEngineListener, done: CallEngineResult)

    fun setMicrophone(on: Boolean, done: CallEngineResult)

    /** 끄면 귀 쪽 스피커·헤드셋. [connect] 전에도 부른다. */
    fun setSpeaker(on: Boolean)

    /** 방을 나가고 오디오 세션을 되돌린다. 들어가는 중에도 부른다. */
    fun close()
}

@ObjCName("CallEngineResult", exact = true)
interface CallEngineResult {
    fun succeeded()

    fun failed(message: String)
}

/** 아무 스레드에서나 부른다. */
@ObjCName("CallEngineListener", exact = true)
interface CallEngineListener {
    fun participantJoined()

    fun reconnecting()

    fun reconnected()

    /** 방에서 끊겼다. */
    fun disconnected()

    /** 일반 전화처럼 다른 소리가 오디오를 가져갔다. */
    fun interrupted()
}

class CallTransportException(message: String) : RuntimeException(message)

/** [CallEngine] 으로 만든 [CallTransport]. */
class EngineCallTransport(
    private val engine: CallEngine,
    /** 연습 전화는 끈 채로 들어가고 「직접 말하기」에서 [setMuted] 로 켠다. */
    private val openMic: Boolean = true,
    private val microphoneAllowed: () -> Boolean,
) : CallTransport {
    @Volatile
    private var onEvent: ((TransportEvent) -> Unit)? = null

    @Volatile
    private var closed = false
    private var connected = false
    private var speaker = false

    /** 끝나기를 기다리는 일. `null` 로 채우면 성공, 글로 채우면 실패다. */
    private var pending: CompletableDeferred<String?>? = null

    private val listener = object : CallEngineListener {
        override fun participantJoined() = emit(TransportEvent.AgentJoined)

        override fun reconnecting() = emit(TransportEvent.Reconnecting)

        override fun reconnected() = emit(TransportEvent.Reconnected)

        override fun disconnected() = emit(TransportEvent.Disconnected)

        override fun interrupted() = emit(TransportEvent.FocusLost)
    }

    override suspend fun connect(url: String, token: String, onEvent: (TransportEvent) -> Unit) {
        if (closed) return
        if (openMic && !microphoneAllowed()) throw CallTransportException("마이크 권한이 없다")
        this.onEvent = onEvent
        engine.setSpeaker(speaker)
        await { engine.connect(url, token, listener, it) }
        if (closed) return
        connected = true
        if (openMic) await { engine.setMicrophone(true, it) }
        if (!closed && engine.hasParticipant) emit(TransportEvent.AgentJoined)
    }

    override suspend fun setMuted(muted: Boolean) {
        // 들어가기 전의 음소거는 부른 쪽이 연결 뒤에 다시 맞춘다.
        if (closed || !connected) return
        try {
            await { engine.setMicrophone(!muted, it) }
        } catch (_: CallTransportException) {
            // 화면과 마이크가 다른 채로 통화를 잇지 않는다.
            emit(TransportEvent.Disconnected)
        }
    }

    override fun setSpeaker(on: Boolean) {
        speaker = on
        if (!closed) engine.setSpeaker(on)
    }

    override fun close() {
        if (closed) return
        closed = true
        onEvent = null
        pending?.complete(null)
        engine.close()
    }

    private fun emit(event: TransportEvent) {
        onEvent?.invoke(event)
    }

    private suspend fun await(start: (CallEngineResult) -> Unit) {
        val result = CompletableDeferred<String?>()
        pending = result
        start(object : CallEngineResult {
            override fun succeeded() {
                result.complete(null)
            }

            override fun failed(message: String) {
                result.complete(message)
            }
        })
        val failure = try {
            result.await()
        } catch (e: CancellationException) {
            close()
            throw e
        }
        if (failure != null) throw CallTransportException(failure)
    }
}

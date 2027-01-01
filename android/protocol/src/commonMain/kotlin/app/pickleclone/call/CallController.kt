package app.pickleclone.call

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.CallJoin
import app.pickleclone.protocol.ServerEvent

interface CallBackend {
    suspend fun create(): ApiResult<CallJoin>

    suspend fun end(callId: String, reason: String)
}

/** 통화 중에 떠 있는 것(마이크 포그라운드 서비스). */
interface CallForeground {
    fun start(pickleName: String)

    fun stop()

    /** 상대가 들어와 통화가 이어졌다. */
    fun connected() {}

    fun muted(muted: Boolean) {}
}

enum class CallPhase { Connecting, Active, Reconnecting, Ended }

/** 사용자가 끝내지 않은 통화에 띄우는 까닭. */
enum class CallNotice { Phone, Silence, MaxLength, Lost, NotJoined, Restart, VoiceUnavailable, ModelStall, Busy, PracticeCall, RateLimited, UsageExhausted, MicDenied, MicBlocked, Failed, Ended }

/** [activeSince] 는 양쪽이 방에 들어온 때. */
data class CallUi(
    val pickleName: String,
    val phase: CallPhase,
    val muted: Boolean = false,
    val speaker: Boolean = false,
    /** 접으면 통화 화면 대신 채팅 위의 작은 카드로 보인다. */
    val collapsed: Boolean = false,
    val activeSince: Long? = null,
    val notice: CallNotice? = null,
)

/** 통화 하나의 상태. 화면이 내려가도(홈 화면) 살아 있도록 앱 수명에 둔다. 모든 호출은 [scope] 의 스레드에서 한다. */
class CallController(
    private val scope: CoroutineScope,
    private val backend: CallBackend,
    private val newTransport: () -> CallTransport,
    private val foreground: CallForeground,
    events: Flow<ServerEvent.Proactive>,
    private val now: () -> Long,
) {
    private class Session {
        var callId: String? = null
        var transport: CallTransport? = null
    }

    private val _state = MutableStateFlow<CallUi?>(null)

    /** null 이면 통화가 없다. */
    val state: StateFlow<CallUi?> = _state.asStateFlow()

    private var session: Session? = null

    /** 방이 먼저 지워지고 `call.changed` 가 뒤에 올 때 까닭을 고친다. */
    private var lastCallId: String? = null

    init {
        scope.launch { events.collect(::onEvent) }
    }

    fun start(pickleName: String) {
        if (session != null) return expand()
        val s = Session()
        session = s
        lastCallId = null
        _state.value = CallUi(pickleName, CallPhase.Connecting)
        foreground.start(pickleName)
        scope.launch { join(s) }
    }

    /** [blocked] 면 권한 창이 더 뜨지 않는다. */
    fun permissionDenied(pickleName: String, blocked: Boolean = false) {
        if (session == null) _state.value = CallUi(pickleName, CallPhase.Ended, notice = if (blocked) CallNotice.MicBlocked else CallNotice.MicDenied)
    }

    /** 종료 버튼·탭 이동은 `user`, 일반 전화는 `phone`. */
    fun end(reason: String = REASON_USER) {
        // 상대가 들어오기 전에 끊은 통화는 연결되지 않은 것이라 서버가 통화 시간을 남기지 않는다.
        val sent = if (reason == REASON_USER && _state.value?.activeSince == null) REASON_NOT_JOINED else reason
        val s = release() ?: return
        _state.value = if (reason == REASON_PHONE) ended(CallNotice.Phone) else null
        s.callId?.let { id -> scope.launch { backend.end(id, sent) } }
    }

    fun toggleMute() {
        setMuted(!(_state.value ?: return).muted)
    }

    fun setMuted(muted: Boolean) {
        if (session == null || _state.value?.muted == muted) return
        foreground.muted(muted)
        _state.update { it?.copy(muted = muted) }
        val transport = session?.transport ?: return
        scope.launch { transport.setMuted(muted) }
    }

    fun toggleSpeaker() {
        val on = !(_state.value ?: return).speaker
        _state.update { it?.copy(speaker = on) }
        session?.transport?.setSpeaker(on)
    }

    fun collapse() = _state.update { it?.copy(collapsed = true) }

    fun expand() = _state.update { it?.copy(collapsed = false) }

    /** 끝난 까닭 한 줄을 닫는다. */
    fun dismiss() {
        if (session == null) _state.value = null
    }

    private suspend fun join(s: Session) {
        val join = when (val r = backend.create()) {
            is ApiResult.Ok -> r.value
            is ApiResult.Failure -> return fail(s, noticeOfError(r.error?.code))
            is ApiResult.NetworkError -> return fail(s, CallNotice.Failed)
        }
        // 만드는 동안 끝냈으면 서버의 통화도 닫는다.
        if (session !== s) return backend.end(join.callId, REASON_NOT_JOINED)
        s.callId = join.callId
        lastCallId = join.callId
        try {
            val transport = newTransport()
            s.transport = transport
            transport.connect(join.url, join.token) { e -> scope.launch { onTransport(s, e) } }
            if (session !== s) return transport.close()
            // 연결하는 동안 누른 음소거·스피커를 맞춘다.
            val ui = _state.value ?: return
            transport.setSpeaker(ui.speaker)
            if (ui.muted) transport.setMuted(true)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            if (session !== s) return
            fail(s, CallNotice.Failed)
            // 스스로 닫은 통화의 `call.changed` 가 방금 띄운 안내를 걷거나 바꾸지 않게 한다.
            lastCallId = null
            backend.end(join.callId, REASON_NOT_JOINED)
        }
    }

    private fun onTransport(s: Session, event: TransportEvent) {
        if (session !== s) return
        when (event) {
            TransportEvent.AgentJoined -> {
                if (_state.value?.activeSince == null) foreground.connected()
                _state.update { it?.copy(phase = CallPhase.Active, activeSince = it.activeSince ?: now()) }
            }
            TransportEvent.Reconnecting -> _state.update { it?.copy(phase = CallPhase.Reconnecting) }
            TransportEvent.Reconnected -> _state.update { it?.copy(phase = if (it.activeSince == null) CallPhase.Connecting else CallPhase.Active) }
            // 서버가 끝낸 것이면 `call.changed` 가 까닭을 알려 준다.
            TransportEvent.Disconnected -> {
                val ui = _state.value
                if (ui?.activeSince != null) return fail(s, if (ui.phase == CallPhase.Reconnecting) CallNotice.Lost else CallNotice.Ended)
                fail(s, CallNotice.Failed)
                s.callId?.let { id -> scope.launch { backend.end(id, REASON_NOT_JOINED) } }
            }
            TransportEvent.FocusLost -> end(REASON_PHONE)
        }
    }

    private fun onEvent(event: ServerEvent.Proactive) {
        if (event.type != "call.changed" || event.text("status") != "ended") return
        val callId = event.text("callId") ?: return
        if (callId != lastCallId) return
        val reason = event.text("endReason")
        val live = session?.callId == callId
        if (live) release() else if (_state.value?.phase != CallPhase.Ended) return
        _state.value = if (reason == REASON_USER) null else ended(noticeOfReason(reason))
    }

    private fun fail(s: Session, notice: CallNotice) {
        if (session !== s) return
        release()
        _state.value = ended(notice)
    }

    private fun release(): Session? {
        val s = session ?: return null
        session = null
        s.transport?.close()
        foreground.stop()
        return s
    }

    private fun ended(notice: CallNotice) = _state.value?.copy(phase = CallPhase.Ended, notice = notice)

    private fun ServerEvent.Proactive.text(key: String) = (payload[key] as? JsonPrimitive)?.contentOrNull

    companion object {
        const val REASON_USER = "user"
        const val REASON_PHONE = "phone"
        const val REASON_NOT_JOINED = "not_joined"

        private fun noticeOfError(code: String?) = when (code) {
            "calls_busy" -> CallNotice.Busy
            "call_active" -> CallNotice.PracticeCall
            "voice_unavailable" -> CallNotice.VoiceUnavailable
            "rate_limited" -> CallNotice.RateLimited
            "usage_exhausted" -> CallNotice.UsageExhausted
            else -> CallNotice.Failed
        }

        private fun noticeOfReason(reason: String?) = when (reason) {
            "phone" -> CallNotice.Phone
            "silence" -> CallNotice.Silence
            "max_length" -> CallNotice.MaxLength
            "usage_exhausted" -> CallNotice.UsageExhausted
            "lost" -> CallNotice.Lost
            "not_joined" -> CallNotice.NotJoined
            "restart" -> CallNotice.Restart
            "voice_unavailable" -> CallNotice.VoiceUnavailable
            "model_stall" -> CallNotice.ModelStall
            else -> CallNotice.Ended
        }
    }
}

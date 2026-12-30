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
import app.pickleclone.protocol.PhoneCall
import app.pickleclone.protocol.PhoneLine
import app.pickleclone.protocol.ServerEvent

interface PhoneBackend {
    suspend fun list(): ApiResult<List<PhoneCall>>

    suspend fun get(id: String): ApiResult<PhoneCall>

    suspend fun lines(id: String): ApiResult<List<PhoneLine>>

    suspend fun pickUp(id: String): ApiResult<CallJoin>

    suspend fun decline(id: String): ApiResult<Unit>

    suspend fun end(id: String, notJoined: Boolean): ApiResult<Unit>

    suspend fun script(id: String, script: String): ApiResult<Unit>
}

/** 상대 역할로 고르는 대본(명세 07 §8). */
enum class PhoneScript(val wire: String) { Accept("accept"), OtherTime("other_time"), Deposit("deposit"), Unknown("unknown"), HangUp("hangup") }

enum class PhonePhase { Ringing, Connecting, Active, Ended }

enum class PhoneNotice { Gone, Ended, Failed }

enum class PhoneError { Request, MicDenied, MicBlocked }

data class PhoneUi(
    val phoneCallId: String,
    val label: String,
    val phase: PhonePhase,
    val busy: Boolean = false,
    val speaker: Boolean = true,
    /** 「직접 말하기」로 마이크를 켠 뒤. */
    val talking: Boolean = false,
    val muted: Boolean = false,
    val script: PhoneScript? = null,
    val error: PhoneError? = null,
    val notice: PhoneNotice? = null,
    /** 방금 한 말. */
    val line: PhoneLine? = null,
)

/** 받는 연습 전화 하나의 상태. 앱 수명에 두고 모든 호출은 [scope] 의 스레드에서 한다. */
class PhoneCallController(
    private val scope: CoroutineScope,
    private val backend: PhoneBackend,
    /** 마이크를 끈 채로 들어가는 전송. */
    private val newTransport: () -> CallTransport,
    private val foreground: CallForeground,
    events: Flow<ServerEvent.Proactive>,
    private val foregroundName: () -> String,
    /** 그 전화가 취소된 것을 알았다. 취소에는 결과 푸시가 없어 걸려 온 알림을 거두는 곳이 여기뿐이다. */
    private val onCancelled: (String) -> Unit = {},
) {
    private val _state = MutableStateFlow<PhoneUi?>(null)

    /** null 이면 받는 화면이 없다. */
    val state: StateFlow<PhoneUi?> = _state.asStateFlow()

    private val _record = MutableStateFlow<String?>(null)

    /** 열어야 하는 전화 기록. 연 쪽이 [recordShown] 을 부른다. */
    val record: StateFlow<String?> = _record.asStateFlow()

    private var transport: CallTransport? = null

    /** 지금 전화에서 상대와 이어진 적이 있는가. 없이 끝나면 서버가 「연결 실패」로 적는다. */
    private var joined = false

    /** 아직 받지도 거절하지도 않은 전화. */
    val ringingId: String? get() = ringing()?.phoneCallId

    val ringingLabel: String? get() = ringing()?.label

    /** 그 전화의 화면에서 걸려 옴·통화를 보여 주는 중이다. */
    fun onScreen(id: String): Boolean {
        val ui = _state.value ?: return false
        return ui.phoneCallId == id && (ringing() != null || ui.phase == PhonePhase.Connecting || ui.phase == PhonePhase.Active)
    }

    /** 마이크를 쓰는 포그라운드 서비스를 띄웠는가. */
    private var inForeground = false

    init {
        scope.launch { events.collect(::onEvent) }
    }

    /** 알림을 눌렀거나([tapped]) 거는 중이 됐다. */
    fun open(id: String, tapped: Boolean = false) {
        if (holding(id)) return
        scope.launch {
            when (val r = backend.get(id)) {
                is ApiResult.Ok -> when (r.value.status) {
                    CALLING -> ring(r.value)
                    CANCELLED -> {
                        onCancelled(id)
                        gone(id)
                    }
                    // 받는 중(다른 화면)·주인 질문 대기는 채팅에서 본다.
                    "active", "waiting_owner", "queued", "awaiting_approval" -> Unit
                    // 걸려 옴과 결과 알림은 데이터가 같고, 결과 알림이 걸려 온 알림의 자리를 덮는다.
                    in REPORTED -> if (tapped) showRecord(id) else gone(id)
                    else -> gone(id)
                }
                is ApiResult.Failure -> if (r.status == 404) gone(id)
                is ApiResult.NetworkError -> Unit
            }
        }
    }

    fun recordShown() {
        _record.value = null
    }

    /** 앱을 열었거나 다시 이어졌다: 거는 중인 전화가 있으면 띄운다. */
    fun check() {
        scope.launch {
            val list = (backend.list() as? ApiResult.Ok)?.value ?: return@launch
            val ui = _state.value
            if (ui?.phase == PhonePhase.Ringing && !ui.busy && list.none { it.id == ui.phoneCallId && it.status == CALLING }) gone(ui.phoneCallId)
            list.filter { it.status == CANCELLED }.forEach { onCancelled(it.id) }
            list.firstOrNull { it.status == CALLING }?.let(::ring)
        }
    }

    fun pickUp() {
        val ui = ringing() ?: return
        val id = ui.phoneCallId
        joined = false
        _state.value = ui.copy(phase = PhonePhase.Connecting, error = null)
        scope.launch {
            val r = backend.pickUp(id)
            // 받는 동안 끊었으면 서버의 전화도 끝낸다.
            if (!holding(id)) {
                if (r is ApiResult.Ok) backend.end(id, notJoined = true)
                return@launch
            }
            val join = when (r) {
                is ApiResult.Ok -> r.value
                is ApiResult.Failure -> return@launch if (r.status == 409 || r.status == 404) gone(id) else retry(id)
                is ApiResult.NetworkError -> return@launch retry(id)
            }
            try {
                val t = newTransport()
                transport = t
                t.connect(join.url, join.token) { e -> scope.launch { onTransport(t, e) } }
                if (transport !== t) return@launch t.close()
                t.setSpeaker(_state.value?.speaker ?: true)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                if (!holding(id)) return@launch
                finish(id, PhoneNotice.Failed)
                backend.end(id, notJoined = true)
            }
        }
    }

    fun decline() {
        val ui = ringing() ?: return
        val id = ui.phoneCallId
        _state.value = ui.copy(busy = true, error = null)
        scope.launch {
            val r = backend.decline(id)
            if (_state.value?.phoneCallId != id) return@launch
            when {
                r is ApiResult.Ok -> _state.value = null
                r is ApiResult.Failure && (r.status == 409 || r.status == 404) -> gone(id)
                else -> retry(id)
            }
        }
    }

    /** 「끊기」, 일반 전화가 옴, 로그아웃. 받기 전이면 아무것도 하지 않는다. */
    fun hangUp() {
        val ui = _state.value ?: return
        if (ui.phase != PhonePhase.Connecting && ui.phase != PhonePhase.Active) return
        release()
        _state.value = null
        scope.launch { backend.end(ui.phoneCallId, notJoined = !joined) }
    }

    /** 로그아웃. */
    fun reset() {
        hangUp()
        _state.value = null
        _record.value = null
    }

    fun choose(script: PhoneScript) {
        val ui = _state.value ?: return
        if (ui.phase != PhonePhase.Active || ui.busy || ui.script != null || ui.talking) return
        _state.value = ui.copy(busy = true, error = null)
        scope.launch {
            val r = backend.script(ui.phoneCallId, script.wire)
            update(ui.phoneCallId) { it.copy(busy = false, script = if (r is ApiResult.Ok) script else null, error = if (r is ApiResult.Ok) null else PhoneError.Request) }
        }
    }

    /** 마이크 권한을 받은 뒤. 첫 번째는 마이크를 켜고, 다음부터는 음소거를 바꾼다. */
    fun talk() {
        val ui = _state.value ?: return
        val t = transport ?: return
        if (ui.phase != PhonePhase.Active) return
        val muted = ui.talking && !ui.muted
        if (!inForeground) {
            inForeground = true
            foreground.start(foregroundName())
        }
        _state.value = ui.copy(talking = true, muted = muted, error = null)
        scope.launch { t.setMuted(muted) }
    }

    /** [blocked] 면 권한 창이 더 뜨지 않는다. */
    fun micDenied(blocked: Boolean = false) = _state.update { it?.copy(error = if (blocked) PhoneError.MicBlocked else PhoneError.MicDenied) }

    fun micAllowed() = _state.update { if (it?.error == PhoneError.MicBlocked) it.copy(error = null) else it }

    fun toggleSpeaker() {
        val on = !(_state.value ?: return).speaker
        _state.update { it?.copy(speaker = on) }
        transport?.setSpeaker(on)
    }

    fun dismiss() {
        if (_state.value?.phase == PhonePhase.Ended) _state.value = null
    }

    private fun ringing() = _state.value?.takeIf { it.phase == PhonePhase.Ringing && !it.busy }

    /** 이 전화의 화면이 살아 있다. */
    private fun holding(id: String) = _state.value?.let { it.phoneCallId == id && it.phase != PhonePhase.Ended } == true

    private fun ring(call: PhoneCall) {
        val ui = _state.value
        // 통화 중인 화면이나 같은 전화의 화면은 덮지 않는다.
        if (ui != null && ui.phase != PhonePhase.Ended && (ui.phase != PhonePhase.Ringing || ui.phoneCallId == call.id)) return
        _state.value = PhoneUi(call.id, call.label, PhonePhase.Ringing)
    }

    private fun gone(id: String) {
        val ui = _state.value
        if (ui != null && ui.phoneCallId != id && ui.phase != PhonePhase.Ended) return
        release()
        _state.value = PhoneUi(id, ui?.label.orEmpty(), PhonePhase.Ended, notice = PhoneNotice.Gone)
    }

    private fun showRecord(id: String) {
        if (_state.value?.phoneCallId == id) _state.value = null
        _record.value = id
    }

    private fun retry(id: String) = update(id) { it.copy(phase = PhonePhase.Ringing, busy = false, error = PhoneError.Request) }

    private fun finish(id: String, notice: PhoneNotice) {
        release()
        update(id) { it.copy(phase = PhonePhase.Ended, notice = notice) }
    }

    private fun update(id: String, change: (PhoneUi) -> PhoneUi) = _state.update { if (it?.phoneCallId == id) change(it) else it }

    private fun release() {
        transport?.close()
        transport = null
        if (inForeground) foreground.stop()
        inForeground = false
    }

    private fun onTransport(t: CallTransport, event: TransportEvent) {
        if (transport !== t) return
        val id = _state.value?.phoneCallId ?: return
        when (event) {
            TransportEvent.AgentJoined, TransportEvent.Reconnected -> {
                if (event == TransportEvent.AgentJoined) joined = true
                update(id) { it.copy(phase = PhonePhase.Active) }
                readLine(id)
            }
            TransportEvent.Reconnecting -> update(id) { it.copy(phase = PhonePhase.Connecting) }
            // 끝난 결과는 `phone.changed` 가 알려 준다.
            TransportEvent.Disconnected -> {
                if (joined) return finish(id, PhoneNotice.Ended)
                finish(id, PhoneNotice.Failed)
                scope.launch { backend.end(id, notJoined = true) }
            }
            TransportEvent.FocusLost -> hangUp()
        }
    }

    private fun onEvent(event: ServerEvent.Proactive) {
        val id = event.text("phoneCallId") ?: return
        if (event.type == "phone.line") return readLine(id)
        if (event.type != "phone.changed") return
        val status = event.text("status") ?: return
        if (status == CALLING) return open(id)
        if (status == CANCELLED) onCancelled(id)
        val ui = _state.value?.takeIf { it.phoneCallId == id } ?: return
        when (ui.phase) {
            // 시간이 지났거나 다른 곳에서 받았다. 거절하는 중이면 그 답이 정한다.
            PhonePhase.Ringing -> if (!ui.busy) gone(id)
            PhonePhase.Connecting, PhonePhase.Active -> when (status) {
                "active", "waiting_owner" -> Unit
                "failed" -> finish(id, PhoneNotice.Failed)
                else -> {
                    release()
                    _state.value = null
                }
            }
            PhonePhase.Ended -> if (ui.notice == PhoneNotice.Ended) {
                if (status == "failed") update(id) { it.copy(notice = PhoneNotice.Failed) } else if (status == "completed") _state.value = null
            }
        }
    }

    private fun readLine(id: String) {
        if (!holding(id) || ringing() != null) return
        scope.launch {
            val last = (backend.lines(id) as? ApiResult.Ok)?.value?.lastOrNull() ?: return@launch
            // 늦게 온 답이 새 말을 덮지 않는다.
            update(id) { if (last.seq > (it.line?.seq ?: 0)) it.copy(line = last) else it }
        }
    }

    private fun ServerEvent.Proactive.text(key: String) = (payload[key] as? JsonPrimitive)?.contentOrNull

    private companion object {
        const val CALLING = "calling"
        const val CANCELLED = "cancelled"

        /** 결과 말풍선과 알림이 있는 상태(명세 07 §8). 취소한 전화에는 없다. */
        val REPORTED = setOf("completed", "no_answer", "declined", "failed")
    }
}

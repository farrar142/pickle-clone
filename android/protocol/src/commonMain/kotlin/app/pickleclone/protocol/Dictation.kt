package app.pickleclone.protocol

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

// 받아쓰기(명세 15 §5). 화면과 OS 에 기대지 않는 흐름만 둔다.

/** 서버의 받아쓰기 경로. */
interface DictationServer {
    suspend fun session(lang: String): ApiResult<DictationSession>

    suspend fun transcribe(lang: String, pcm: ByteArray): ApiResult<String>

    /** 이어 올리는 받아쓰기를 연다. [onPartial] 은 지금까지의 글 전부이고 아무 스레드에서나 온다. */
    fun live(lang: String, onPartial: (String) -> Unit): DictationLive? = null
}

/** 말하는 동안 올리는 길. */
interface DictationLive {
    /** 녹음 스레드에서 부른다. 열리기 전의 소리는 쌓아 둔다. */
    fun send(pcm: ByteArray)

    /** 다 올렸다. 확정한 글, 못 받았으면 null. */
    suspend fun finish(): String?

    fun close()
}

/** 서버 방식의 녹음. 소리는 메모리에만 둔다. */
interface PcmRecorder {
    /** 녹음을 시작한다. 못 열면 false. [onLevel] 은 소리 크기(0..1), [onChunk] 는 방금 모은 PCM. */
    fun start(onLevel: (Float) -> Unit, onChunk: (ByteArray) -> Unit): Boolean

    /** 멈추고 모은 PCM16 16kHz mono(little endian)를 넘긴다. */
    fun stop(): ByteArray

    /** 버린다. 녹음 중이 아니어도 된다. */
    fun cancel()
}

/** 휴대폰의 음성 인식. 한 번 [start] 는 말이 끊기면 끝난다. 부르는 쪽과 [SpeechListener] 는 메인 스레드다. */
interface DeviceSpeech {
    val available: Boolean

    fun start(lang: String, listener: SpeechListener)

    /** 듣기를 마친다. 알아들은 글이 [SpeechListener.onResult] 로 온다. */
    fun stop()

    /** 버린다. 듣는 중이 아니어도 된다. */
    fun cancel()
}

interface SpeechListener {
    /** 이번 듣기에서 지금까지 알아들은 글. */
    fun onPartial(text: String)

    fun onLevel(level: Float)

    fun onResult(text: String)

    fun onError(error: SpeechError)
}

enum class SpeechError { NoSpeech, Unavailable }

enum class DictationPhase { Idle, Starting, Listening, Transcribing }

enum class DictationNotice { NoSpeech, Unavailable, SayAgain }

data class DictationState(
    val phase: DictationPhase = DictationPhase.Idle,
    val level: Float = 0f,
    /** 말하는 동안의 글. */
    val partial: String = "",
    /** 게이트웨이가 모델을 올리는 중이다. */
    val preparing: Boolean = false,
    val notice: DictationNotice? = null,
    /** 입력칸에 넣을 글. 넣은 쪽이 [Dictation.consume] 을 부른다. */
    val result: String? = null,
    /** 서버에 받아쓰기 경로가 없다. 마이크를 감춘다. */
    val unsupported: Boolean = false,
) {
    val active: Boolean get() = phase != DictationPhase.Idle
}

private const val SESSION_TIMEOUT_MS = 6_000L

/** 「중지」 뒤 인식기의 답을 기다리는 시간. */
private const val STOP_WAIT_MS = 3_000L

/** 0.1초보다 짧은 녹음은 말소리가 없는 것이다. */
private const val MIN_PCM_BYTES = 3_200

/** 글 없이 이만큼 이어 끝나면 그만 듣는다. */
private const val MAX_EMPTY_ROUNDS = 12

/** 서버가 길이를 알려 주지 않을 때(지난 서버)와 알려 줄 수 있는 가장 긴 길이. */
private const val DEFAULT_SECONDS = 60
const val MAX_DICTATION_SECONDS = 600

private fun join(a: String, b: String): String = if (a.isEmpty()) b else if (b.isEmpty()) a else "$a $b"

/**
 * 마이크 한 번의 흐름: 서버에 방식을 묻고, 서버 방식은 녹음해 보내고 기기 방식은 「중지」나 최대 길이까지 이어 듣는다.
 * 글은 [DictationState.result] 로만 나오고 보내지 않는다. [scope] 는 메인 스레드다.
 */
class Dictation(
    private val server: DictationServer,
    private val recorder: PcmRecorder,
    private val speech: DeviceSpeech,
    private val scope: CoroutineScope,
) {
    private val _state = MutableStateFlow(DictationState())
    val state: StateFlow<DictationState> = _state.asStateFlow()

    /** 지금 흐름의 번호. 늦게 온 답과 콜백은 버린다. */
    private var run = 0
    private var job: Job? = null
    private var timer: Job? = null
    private var lang = "ko"
    private var onDevice = false
    private var stopping = false
    private var heard = ""
    private var emptyRounds = 0
    private var maxSeconds = DEFAULT_SECONDS
    private var live: DictationLive? = null

    fun start(lang: String) {
        if (_state.value.active) return
        val id = ++run
        this.lang = lang
        onDevice = false
        _state.value = DictationState(DictationPhase.Starting)
        job = scope.launch {
            val answer = withTimeoutOrNull(SESSION_TIMEOUT_MS) { server.session(lang) }
            if (id != run) return@launch
            if (answer is ApiResult.Failure && answer.status == 404) {
                end(DictationState(unsupported = true))
                return@launch
            }
            val session = (answer as? ApiResult.Ok)?.value
            maxSeconds = session?.maxSeconds?.coerceIn(1, MAX_DICTATION_SECONDS) ?: DEFAULT_SECONDS
            if (session?.mode == "server" && record(id, session.stream)) {
                _state.update { DictationState(DictationPhase.Listening, preparing = session.loading, partial = it.partial) }
                limit(id)
            } else {
                maxSeconds = minOf(maxSeconds, DEFAULT_SECONDS)
                listenOnDevice(id, notice = null)
            }
        }
    }

    private fun record(id: Int, stream: Boolean): Boolean {
        val opened = if (stream) server.live(lang) { text -> scope.launch { heardSoFar(id, text) } } else null
        val started = recorder.start({ loudness(id, it) }, { opened?.send(it) })
        if (started) live = opened else opened?.close()
        return started
    }

    private fun heardSoFar(id: Int, text: String) {
        if (id == run) _state.update { if (it.active) it.copy(partial = text) else it }
    }

    private fun closeLive() {
        live?.close()
        live = null
    }

    /** 「중지」. 알아들은 글을 낸다. */
    fun stop() {
        when (_state.value.phase) {
            DictationPhase.Starting -> cancel()
            DictationPhase.Listening -> if (onDevice) stopDevice() else stopRecording()
            else -> Unit
        }
    }

    /** 「취소」, 화면을 벗어남, 전화가 옴. */
    fun cancel() {
        if (!_state.value.active) return
        recorder.cancel()
        speech.cancel()
        end(DictationState())
    }

    fun consume() = _state.update { it.copy(result = null) }

    fun dismissNotice() = _state.update { it.copy(notice = null) }

    private fun end(state: DictationState) {
        run++
        timer?.cancel()
        job?.cancel()
        closeLive()
        _state.value = state
    }

    private fun loudness(id: Int, level: Float) {
        if (id == run) _state.update { if (it.phase == DictationPhase.Listening) it.copy(level = level) else it }
    }

    private fun limit(id: Int) {
        timer?.cancel()
        timer = scope.launch {
            delay(maxSeconds * 1_000L)
            if (id == run) stop()
        }
    }

    private fun stopRecording() {
        timer?.cancel()
        val id = run
        val pcm = recorder.stop()
        if (pcm.size < MIN_PCM_BYTES) {
            end(DictationState(notice = DictationNotice.NoSpeech))
            return
        }
        _state.update { it.copy(phase = DictationPhase.Transcribing, level = 0f) }
        val open = live
        job = scope.launch {
            // 이어 올린 것이 끊겼으면 모아 둔 소리를 통째로 보낸다.
            val answer = open?.finish()?.let { ApiResult.Ok(it) } ?: server.transcribe(lang, pcm)
            if (id != run) return@launch
            closeLive()
            when {
                answer !is ApiResult.Ok -> listenOnDevice(id, DictationNotice.SayAgain)
                answer.value.isBlank() -> end(DictationState(notice = DictationNotice.NoSpeech))
                else -> end(DictationState(result = answer.value))
            }
        }
    }

    private fun listenOnDevice(id: Int, notice: DictationNotice?) {
        if (!speech.available) {
            end(DictationState(notice = DictationNotice.Unavailable))
            return
        }
        onDevice = true
        stopping = false
        heard = ""
        emptyRounds = 0
        _state.value = DictationState(DictationPhase.Listening, notice = notice)
        limit(id)
        listen(id)
    }

    private fun listen(id: Int) {
        speech.start(
            lang,
            object : SpeechListener {
                override fun onPartial(text: String) {
                    if (id == run) _state.update { it.copy(partial = join(heard, text.trim())) }
                }

                override fun onLevel(level: Float) = loudness(id, level)

                override fun onResult(text: String) {
                    if (id == run) round(id, text.trim())
                }

                override fun onError(error: SpeechError) {
                    if (id != run) return
                    if (error == SpeechError.NoSpeech) round(id, "") else finishDevice(_state.value.partial, DictationNotice.Unavailable)
                }
            },
        )
    }

    /** 듣기 한 번이 끝났다. 말이 끊겼거나 OS 의 한도라 다시 시작한다. */
    private fun round(id: Int, text: String) {
        heard = join(heard, text)
        emptyRounds = if (text.isEmpty()) emptyRounds + 1 else 0
        if (stopping || emptyRounds >= MAX_EMPTY_ROUNDS) {
            finishDevice(heard, DictationNotice.NoSpeech)
        } else {
            _state.update { it.copy(partial = heard, notice = if (heard.isEmpty()) it.notice else null) }
            listen(id)
        }
    }

    private fun stopDevice() {
        if (stopping) return
        stopping = true
        timer?.cancel()
        val id = run
        speech.stop()
        if (id == run) {
            timer = scope.launch {
                delay(STOP_WAIT_MS)
                if (id == run) finishDevice(_state.value.partial, DictationNotice.NoSpeech)
            }
        }
    }

    private fun finishDevice(text: String, otherwise: DictationNotice) {
        speech.cancel()
        end(if (text.isNotBlank()) DictationState(result = text) else DictationState(notice = otherwise))
    }
}

package app.pickleclone.protocol

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable

/** `GET /v1/requests/{id}/live-view`. `url` 은 `ready` 일 때만 있다. [takeover] 가 거짓이면 넘겨받을 수 없는 화면이다(MCP 연결 작업). */
@Serializable
data class LiveViewResponse(val status: String, val error: String? = null, val url: String? = null, val takeover: Boolean = true)

/** 일하는 동안의 직접 조작. [requestId] 가 오면 넘겨받을 화면이 열린 것이다. */
@Serializable
data class TaskTakeoverResponse(val asked: Boolean, val requestId: String? = null, val full: Boolean = false)

/** 연결에 쓰는 두 호출. */
interface LiveViewApi {
    suspend fun prepare(): ApiResult<Unit>

    suspend fun view(): ApiResult<LiveViewResponse>
}

enum class LivePhase {
    /** 「화면을 여는 중」. */
    Opening,

    /** 「연결하는 중」. */
    Connecting,
    Live,

    /** 「끝난 요청이에요」. */
    NotPending,

    /** 「브라우저가 닫혔어요」. */
    BrowserGone,

    /** 「다른 기기에서 열었어요」. */
    Replaced,

    /** 「화면을 열지 못했어요」+「다시」. */
    Failed,
}

/** WebView 가 열 주소. 토큰이 한 번이라 `generation` 마다 새 WebView 다. */
data class LivePageLoad(val url: String, val generation: Int)

/** 마감. `endsAtMs` 는 앱의 단조 시계다(폰의 벽시계에 기대지 않는다). */
data class LiveCountdown(val endsAtMs: Long, val capped: Boolean)

data class LiveViewState(
    val phase: LivePhase = LivePhase.Opening,
    val page: LivePageLoad? = null,
    val countdown: LiveCountdown? = null,
    /** 페이지가 알린 앞 문서의 호스트. 아직 없으면 null, 알 수 없는 화면이면 빈 문자열. */
    val host: String? = null,
    /** 붙어 있던 영상이 끊긴 때(앱의 단조 시계). 끊기지 않았으면 null. */
    val stalledSinceMs: Long? = null,
    /** 「직접 조작」을 둘 수 있는가. 서버의 첫 답이 오기 전에는 거짓이다. */
    val takeover: Boolean = false,
)

/**
 * 직접 조작 화면의 연결 상태(넷째 조각 명세 §9). 안드로이드에 기대지 않아 JVM 에서 가상 시각으로 시험한다.
 * 새 주소를 받아 [LiveViewState.page] 에 내고, 페이지가 알리는 상태를 받아 다시 연결한다.
 */
class LiveViewEngine(
    private val api: LiveViewApi,
    private val scope: CoroutineScope,
    /** 받은 `url` 을 열어도 되는가(빌드한 live 주소의 출처). */
    private val allowed: (String) -> Boolean,
    private val now: () -> Long,
) {
    private val _state = MutableStateFlow(LiveViewState())
    val state: StateFlow<LiveViewState> = _state

    private var connecting: Job? = null
    private var watchdog: Job? = null
    private var leaving: Job? = null
    private var sleeping = false
    private var opened = false
    /** 마지막으로 붙은(또는 「다시」를 누른) 뒤 간격을 두고 다시 해 본 횟수. */
    private var retries = 0
    /** 붙어 있던 것이 끊기면 첫 번은 바로 연다. */
    private var reopenNow = false
    private var generation = 0
    private var claimed = 0
    /** 영상이 한 번이라도 나온 페이지의 세대. */
    private var shown = 0
    /** 다시 여는 동안 마지막 화면만 남긴 앞 페이지다. */
    private var stale = false

    private val ended: Boolean
        get() = _state.value.phase in setOf(LivePhase.NotPending, LivePhase.BrowserGone, LivePhase.Replaced, LivePhase.Failed)

    fun start() = connect(0)

    /** 「다시」. */
    fun retry() {
        if (_state.value.phase != LivePhase.Failed) return
        retries = 0
        _state.update { it.copy(phase = if (opened) LivePhase.Connecting else LivePhase.Opening) }
        connect(0)
    }

    /** 그 주소를 WebView 가 처음 쓰는가. 다시 만들어진 WebView 는 쓴 토큰으로 열 수 없다. */
    fun claim(generation: Int): Boolean = (generation > claimed).also { if (it) claimed = generation }

    /** 페이지의 `PickleLiveNative.state`. 앞 세대 페이지의 말은 버린다. */
    fun pageState(generation: Int, value: String) {
        if (generation != this.generation || _state.value.page == null) return
        when (value) {
            "ready" -> {
                // 새 주소를 받기 전에 영상이 돌아왔다.
                if (stale) connecting?.cancel()
                stale = false
                shown = generation
                watchdog?.cancel()
                retries = 0
                reopenNow = true
                opened = true
                _state.update { it.copy(phase = LivePhase.Live, stalledSinceMs = null) }
            }
            // 페이지는 3초 동안 새 프레임이 없으면 알린다. 처음부터 10초면 다시 연다.
            "stalled" -> {
                if (_state.value.phase != LivePhase.Live) return
                _state.update { it.copy(phase = LivePhase.Connecting, stalledSinceMs = now()) }
                watch(STALL_REOPEN_MS)
            }
            "closed" -> if (!stale) reopen(keepPicture = true)
            "replaced" -> end(LivePhase.Replaced)
        }
    }

    fun deadline(generation: Int, remainingSec: Long, capped: Boolean) {
        if (generation != this.generation || ended) return
        _state.update { it.copy(countdown = LiveCountdown(now() + remainingSec.coerceAtLeast(0) * 1000, capped)) }
    }

    fun host(generation: Int, host: String) {
        if (generation != this.generation || ended) return
        _state.update { it.copy(host = host) }
    }

    /** 렌더러가 죽었거나 페이지를 못 받았다: 새 WebView 에 새 주소. */
    fun pageLost(generation: Int) {
        if (generation != this.generation || _state.value.page == null) return
        // 마지막 화면만 남긴 페이지면 그 그림만 버린다. 새 주소는 이미 받는 중이다.
        if (stale) _state.update { it.copy(page = null) } else reopen(keepPicture = false)
    }

    /** 화면을 떠났다. 60초 뒤 끊는다. */
    fun leave() {
        if (leaving != null || sleeping || ended) return
        leaving = scope.launch {
            delay(LEAVE_MS)
            sleep()
        }
    }

    fun resume() {
        leaving?.cancel()
        leaving = null
        if (sleeping) {
            sleeping = false
            retries = 0
            reopenNow = false
            connect(0)
        }
    }

    fun close() {
        leaving?.cancel()
        stopJobs()
        _state.update { it.copy(page = null) }
    }

    private fun sleep() {
        sleeping = true
        stale = false
        leaving?.cancel()
        leaving = null
        stopJobs()
        _state.update { it.copy(phase = if (opened) LivePhase.Connecting else LivePhase.Opening, page = null, stalledSinceMs = null) }
    }

    private fun stopJobs() {
        connecting?.cancel()
        watchdog?.cancel()
    }

    private fun end(phase: LivePhase) {
        stopJobs()
        leaving?.cancel()
        leaving = null
        _state.update { it.copy(phase = phase, page = null, countdown = null, stalledSinceMs = null) }
    }

    private fun watch(ms: Long) {
        watchdog?.cancel()
        watchdog = scope.launch {
            delay(ms)
            reopen(keepPicture = true)
        }
    }

    /**
     * 새 주소로 다시 연다. 한 번도 붙지 못했고 더 해 볼 것이 없으면 열지 못한 것이다. 붙어 있던 화면은 요청이 끝날 때까지 계속 해 본다.
     * [keepPicture]: 페이지가 살아 있고 영상이 나온 적이 있으면 새 주소가 올 때까지 마지막 화면을 둔다.
     */
    private fun reopen(keepPicture: Boolean) {
        if (ended || sleeping) return
        // 떠난 동안에는 열 WebView 가 없다: 횟수를 쓰지 않고 돌아올 때 연다.
        if (leaving != null) return sleep()
        val wait = if (reopenNow) 0 else retryWait() ?: return end(LivePhase.Failed)
        reopenNow = false
        stopJobs()
        stale = keepPicture && shown == generation
        _state.update {
            it.copy(
                phase = if (opened) LivePhase.Connecting else LivePhase.Opening,
                page = if (stale) it.page else null,
                stalledSinceMs = it.stalledSinceMs ?: if (opened) now() else null,
            )
        }
        connect(wait)
    }

    /** 2·4·8초. 다 썼으면 null. */
    private fun nextBackoff(): Long? = BACKOFF_MS.getOrNull(retries)?.also { retries++ }

    /** 다음 시도까지의 간격. 한 번도 붙지 못했고 간격을 다 썼으면 null. */
    private fun retryWait(): Long? = nextBackoff() ?: if (opened) BACKOFF_MS.last() else null

    private fun connect(waitMs: Long) {
        connecting?.cancel()
        connecting = scope.launch {
            delay(waitMs)
            var prepared = false
            var polls = 0
            while (true) {
                // `prepare` 는 분당 10건이라 한 번 받아들여지면 주소만 다시 묻는다.
                val answer = if (prepared) api.view() else api.prepare().let { r ->
                    when (r) {
                        is ApiResult.Ok -> {
                            prepared = true
                            api.view()
                        }
                        is ApiResult.Failure -> r
                        is ApiResult.NetworkError -> r
                    }
                }
                if (answer is ApiResult.Ok) _state.update { it.copy(takeover = answer.value.takeover) }
                when (answer) {
                    is ApiResult.Ok -> when (answer.value.status) {
                        "ready" -> return@launch load(answer.value.url)
                        "not_pending" -> return@launch end(LivePhase.NotPending)
                        "browser_gone" -> return@launch end(LivePhase.BrowserGone)
                        "preparing" -> {
                            if (++polls > MAX_POLLS) {
                                if (!opened) return@launch end(LivePhase.Failed)
                                polls = 0
                                prepared = false
                            }
                            // `live-view` 는 분당 30건이라 곧 2초 간격으로 늦춘다.
                            delay(if (polls == 1) FIRST_POLL_MS else POLL_MS)
                        }
                        else -> {
                            if (!opened) return@launch end(LivePhase.Failed)
                            prepared = false
                            delay(BACKOFF_MS.last())
                        }
                    }
                    is ApiResult.Failure -> {
                        if (answer.status == 404) return@launch end(LivePhase.NotPending)
                        delay(retryWait() ?: return@launch end(LivePhase.Failed))
                    }
                    is ApiResult.NetworkError -> {
                        // api 나 live 가 다시 떴을 수 있다: 연결부터 다시 시킨다.
                        prepared = false
                        delay(retryWait() ?: return@launch end(LivePhase.Failed))
                    }
                }
            }
        }
    }

    private fun load(url: String?) {
        if (url == null || !allowed(url)) return end(LivePhase.Failed)
        stale = false
        _state.update { it.copy(page = LivePageLoad(url, ++generation)) }
        watch(LOAD_TIMEOUT_MS)
    }

    companion object {
        /** 연 페이지가 `ready` 를 알릴 때까지. */
        const val LOAD_TIMEOUT_MS = 10_000L
        /** `stalled`(3초) 뒤 더 기다리는 시간. */
        const val STALL_REOPEN_MS = 7_000L
        const val LEAVE_MS = 60_000L
        const val FIRST_POLL_MS = 1_000L
        const val POLL_MS = 2_000L
        const val MAX_POLLS = 30
        private val BACKOFF_MS = longArrayOf(2_000, 4_000, 8_000)
    }
}

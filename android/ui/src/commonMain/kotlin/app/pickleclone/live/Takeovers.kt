package app.pickleclone.live

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.LivePhase
import app.pickleclone.protocol.LiveViewApi
import app.pickleclone.protocol.LiveViewEngine
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.SessionManager
import app.pickleclone.ui.elapsedMillis

/** 지금 붙들고 있는 직접 조작. [visible] 이 거짓이면 화면을 떠난 것이고 연결은 잠시 더 남는다. */
data class OpenTakeover(val requestId: String, val cardHost: String, val engine: LiveViewEngine, val visible: Boolean, val viewOnly: Boolean = false, val asked: Boolean = false, val full: Boolean = false)

/** 「다 했어요」·「그만두기」를 보내는 중이거나 못 보냈다. */
data class TakeoverAnswer(val done: Boolean, val failed: Boolean)

/** 직접 조작 화면과 카드의 답. */
class Takeovers(
    private val api: PickleApi,
    private val sessions: SessionManager,
    private val scope: CoroutineScope,
    /** 빌드한 `LIVE_URL`. 비어 있으면 화면을 열지 않는다. */
    liveUrl: String,
    private val now: () -> Long = { elapsedMillis() },
    /** 넘겨받겠다고 한 뒤 요청이 열렸는지 다시 묻는 간격. */
    private val pollMs: Long = 3_000,
) {
    private val origin = originOf(liveUrl)

    val canOpen: Boolean get() = origin != null

    private val _open = MutableStateFlow<OpenTakeover?>(null)
    val open: StateFlow<OpenTakeover?> = _open

    private var asking: Job? = null

    private val _answers = MutableStateFlow<Map<String, TakeoverAnswer>>(emptyMap())
    val answers: StateFlow<Map<String, TakeoverAnswer>> = _answers

    /** 그 주소가 빌드한 live 주소와 같은 출처인가. */
    fun allowed(url: String): Boolean {
        val live = origin ?: return false
        return originOf(url) == live
    }

    fun show(requestId: String, cardHost: String) = open(requestId, cardHost, viewOnly = false)

    /** 일하는 동안의 화면 보기. 작업 id 가 요청 id 자리에 온다. */
    fun view(taskId: String) = open(taskId, "", viewOnly = true)

    private fun open(requestId: String, cardHost: String, viewOnly: Boolean) {
        if (!canOpen) return
        val cur = _open.value
        if (cur != null && cur.requestId == requestId && cur.engine.state.value.phase !in OVER) {
            cur.engine.resume()
            _open.value = cur.copy(visible = true)
            return
        }
        cur?.engine?.close()
        val engine = LiveViewEngine(if (viewOnly) taskViewApi(requestId) else viewApi(requestId), scope, ::allowed, now)
        _open.value = OpenTakeover(requestId, cardHost, engine, visible = true, viewOnly)
        engine.start()
    }

    /** 보던 화면을 넘겨받는다. 요청이 열리면 그 화면으로 바꾼다. 그때까지는 [OpenTakeover.asked] 다. */
    fun take() {
        val cur = _open.value ?: return
        if (!cur.viewOnly || cur.asked) return
        _open.value = cur.copy(asked = true)
        val taskId = cur.requestId
        fun waiting() = _open.value?.takeIf { it.viewOnly && it.asked && it.requestId == taskId }
        asking?.cancel()
        asking = scope.launch {
            var result = sessions.authorized { api.askTaskTakeover(it, taskId) }
            if (result !is ApiResult.Ok) {
                waiting()?.let { _open.value = it.copy(asked = false) }
                return@launch
            }
            while (true) {
                val held = waiting() ?: return@launch
                val answer = (result as? ApiResult.Ok)?.value
                val requestId = answer?.requestId
                if (requestId != null && held.visible) return@launch show(requestId, "")
                if (answer != null && answer.full != held.full) _open.value = held.copy(full = answer.full)
                // 받지 않았거나 일이 끝났다.
                if (answer != null && !answer.asked && requestId == null) break
                // 조회 실패는 다음 차례에 다시 묻는다.
                delay(pollMs)
                if (waiting()?.visible == true) result = sessions.authorized { api.taskTakeover(it, taskId) }
            }
            waiting()?.let { _open.value = it.copy(asked = false, full = false) }
        }
    }

    /** 화면을 떠난다. 끝난 화면은 바로 버린다. */
    fun hide() {
        val cur = _open.value ?: return
        if (cur.engine.state.value.phase in OVER) return close()
        cur.engine.leave()
        _open.value = cur.copy(visible = false)
    }

    fun close() {
        _open.value?.engine?.close()
        _open.value = null
    }

    fun answer(requestId: String, done: Boolean) {
        if (_answers.value[requestId]?.failed == false) return
        _answers.update { it + (requestId to TakeoverAnswer(done, failed = false)) }
        scope.launch {
            val result = sessions.authorized { api.answerTakeover(it, requestId, done) }
            // 없는 요청(404)은 닫힌 것과 같다.
            if (result is ApiResult.Ok || (result is ApiResult.Failure && result.status == 404)) {
                _answers.update { it - requestId }
                if (_open.value?.requestId == requestId) close()
            } else {
                _answers.update { it + (requestId to TakeoverAnswer(done, failed = true)) }
            }
        }
    }

    private fun viewApi(requestId: String) = object : LiveViewApi {
        override suspend fun prepare() = sessions.authorized { api.prepareLiveView(it, requestId) }

        override suspend fun view() = sessions.authorized { api.liveView(it, requestId) }
    }

    private fun taskViewApi(taskId: String) = object : LiveViewApi {
        override suspend fun prepare() = sessions.authorized { api.prepareTaskLiveView(it, taskId) }

        override suspend fun view() = sessions.authorized { api.taskLiveView(it, taskId) }
    }

    private companion object {
        val OVER = setOf(LivePhase.NotPending, LivePhase.BrowserGone, LivePhase.Replaced)
    }
}

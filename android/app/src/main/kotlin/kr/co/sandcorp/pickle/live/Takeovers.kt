package kr.co.sandcorp.pickle.live

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.LivePhase
import kr.co.sandcorp.pickle.protocol.LiveViewApi
import kr.co.sandcorp.pickle.protocol.LiveViewEngine
import kr.co.sandcorp.pickle.protocol.PickleApi
import kr.co.sandcorp.pickle.protocol.SessionManager
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** 지금 붙들고 있는 직접 조작. [visible] 이 거짓이면 화면을 떠난 것이고 연결은 잠시 더 남는다. */
data class OpenTakeover(val requestId: String, val cardHost: String, val engine: LiveViewEngine, val visible: Boolean)

/** 「다 했어요」·「그만두기」를 보내는 중이거나 못 보냈다. */
data class TakeoverAnswer(val done: Boolean, val failed: Boolean)

/** 직접 조작 화면과 카드의 답. 안드로이드에 기대지 않는다. */
class Takeovers(
    private val api: PickleApi,
    private val sessions: SessionManager,
    private val scope: CoroutineScope,
    /** 빌드한 `LIVE_URL`. 비어 있으면 화면을 열지 않는다. */
    liveUrl: String,
    private val now: () -> Long = { System.nanoTime() / 1_000_000 },
) {
    private val origin = liveUrl.toHttpUrlOrNull()

    val canOpen: Boolean get() = origin != null

    private val _open = MutableStateFlow<OpenTakeover?>(null)
    val open: StateFlow<OpenTakeover?> = _open

    private val _answers = MutableStateFlow<Map<String, TakeoverAnswer>>(emptyMap())
    val answers: StateFlow<Map<String, TakeoverAnswer>> = _answers

    /** 그 주소가 빌드한 live 주소와 같은 출처인가. */
    fun allowed(url: String): Boolean {
        val live = origin ?: return false
        val u = url.toHttpUrlOrNull() ?: return false
        return u.scheme == live.scheme && u.host == live.host && u.port == live.port
    }

    fun show(requestId: String, cardHost: String) {
        if (!canOpen) return
        val cur = _open.value
        if (cur != null && cur.requestId == requestId && cur.engine.state.value.phase !in OVER) {
            cur.engine.resume()
            _open.value = cur.copy(visible = true)
            return
        }
        cur?.engine?.close()
        val engine = LiveViewEngine(viewApi(requestId), scope, ::allowed, now)
        _open.value = OpenTakeover(requestId, cardHost, engine, visible = true)
        engine.start()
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

    private companion object {
        val OVER = setOf(LivePhase.NotPending, LivePhase.BrowserGone, LivePhase.Replaced)
    }
}

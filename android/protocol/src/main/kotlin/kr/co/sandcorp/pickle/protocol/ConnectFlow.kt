package kr.co.sandcorp.pickle.protocol

import java.net.URI
import java.net.URLDecoder
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.json.JsonObject

/** 열려는 연결. [connectionId] 는 「다시 연결」, [actionId] 는 채팅의 연결 카드에서 온 것. */
data class ConnectRequest(val provider: String = GOOGLE, val connectionId: String? = null, val actionId: String? = null) {
    companion object {
        const val GOOGLE = "google"
        const val NAVER = "naver"
    }
}

enum class ConnectProblem { Denied, Expired, Failed, Network, NoScope, InUse, WrongAccount, AccessOff, NaverLogin }

sealed interface ConnectStart {
    data class Open(val url: String) : ConnectStart

    /** [code] 는 서버의 오류 코드. 닿지 못했으면 null. */
    data class Failed(val code: String?) : ConnectStart
}

/**
 * 연결의 앱 쪽 흐름(명세 06 §4). 구글은 시작 → Custom Tab → `/app/connect` → `app_verifier` 로 끝내기.
 * 결과는 `connection.updated`·`connection.failed` 로 온다.
 */
class ConnectFlow(
    private val api: PickleApi,
    private val sessions: SessionManager,
    private val store: SessionStore = InMemorySessionStore(),
    private val serverBaseUrl: String = "",
    private val newVerifier: () -> String = AppVerifier::newVerifier,
) {
    private val _request = MutableStateFlow<ConnectRequest?>(null)

    /** 채팅 카드에서 연 「연결 전 안내」. */
    val request: StateFlow<ConnectRequest?> = _request

    private val _problem = MutableStateFlow<ConnectProblem?>(null)
    val problem: StateFlow<ConnectProblem?> = _problem

    /** 끝내기를 보내고 결과 이벤트를 기다리는 중. 동의 화면을 닫고 만 흐름의 실패는 알리지 않는다. */
    @Volatile private var awaiting = false
    @Volatile private var awaitingProvider = ConnectRequest.GOOGLE

    fun open(request: ConnectRequest) {
        _request.value = request
    }

    fun close() {
        _request.value = null
    }

    fun problemShown() {
        _problem.value = null
    }

    fun clear() {
        close()
        problemShown()
        awaiting = false
        store.setConnectVerifier(null)
    }

    /** 「동의하고 연결」. 동의 주소를 받아 온다. */
    suspend fun start(request: ConnectRequest): ConnectStart {
        val verifier = newVerifier()
        store.setConnectVerifier(verifier)
        return when (val r = sessions.authorized { api.startGoogleConnect(it, AppVerifier.challenge(verifier), request.connectionId, request.actionId) }) {
            is ApiResult.Ok -> ConnectStart.Open(r.value)
            is ApiResult.Failure -> ConnectStart.Failed(r.error?.code.orEmpty())
            is ApiResult.NetworkError -> ConnectStart.Failed(null)
        }
    }

    /** 연결 복귀 주소(`/app/connect`)면 처리하고 true. */
    suspend fun onLink(url: String?): Boolean {
        val query = connectQuery(url) ?: return false
        // 시작한 적 없는(이미 쓴) 링크는 버린다.
        val verifier = store.connectVerifier() ?: return true
        if (sessions.current() == null) return true
        store.setConnectVerifier(null)
        close()
        val error = query["error"]
        val ticket = query["t"]
        if (error != null || ticket.isNullOrEmpty()) {
            _problem.value = when (error) {
                "access_denied" -> ConnectProblem.Denied
                "state_expired" -> ConnectProblem.Expired
                else -> ConnectProblem.Failed
            }
            return true
        }
        awaitingProvider = ConnectRequest.GOOGLE
        awaiting = true
        when (val r = sessions.authorized { api.completeGoogleConnect(it, ticket, verifier) }) {
            is ApiResult.Ok -> Unit
            is ApiResult.Failure -> {
                awaiting = false
                _problem.value = if (r.status == 404) ConnectProblem.Expired else ConnectProblem.Failed
            }
            is ApiResult.NetworkError -> {
                // 표는 아직 살아 있을 수 있다. 「앱에서 열기」를 다시 누를 수 있게 남긴다.
                awaiting = false
                store.setConnectVerifier(verifier)
                _problem.value = ConnectProblem.Network
            }
        }
        return true
    }

    /**
     * 네이버 연결. 로그인 확인은 서버가 뒤에서 하고 결과는 이벤트로 온다.
     * [record] 는 애플리케이션 비밀번호의 암호화 기록, [bind] 는 그 서명. 보냈으면 null.
     */
    suspend fun connectNaver(request: ConnectRequest, address: String, record: JsonObject, bind: String): ConnectStart.Failed? {
        // 결과 이벤트가 응답보다 먼저 올 수 있다.
        awaitingProvider = ConnectRequest.NAVER
        awaiting = true
        val failed = when (val r = sessions.authorized { api.connectNaver(it, address, record, bind, request.connectionId, request.actionId) }) {
            is ApiResult.Ok -> null
            is ApiResult.Failure -> ConnectStart.Failed(r.error?.code.orEmpty())
            is ApiResult.NetworkError -> ConnectStart.Failed(null)
        }
        if (failed != null) awaiting = false
        return failed
    }

    fun onUpdated() {
        awaiting = false
    }

    /** `connection.failed` 의 `reason`. */
    fun onFailed(reason: String?) {
        if (!awaiting) return
        awaiting = false
        _problem.value = when (reason) {
            "no_scope" -> ConnectProblem.NoScope
            "in_use" -> ConnectProblem.InUse
            "wrong_account" -> ConnectProblem.WrongAccount
            "access_off" -> ConnectProblem.AccessOff
            else -> if (awaitingProvider == ConnectRequest.NAVER) ConnectProblem.NaverLogin else ConnectProblem.Failed
        }
    }

    private fun connectQuery(url: String?): Map<String, String>? {
        if (url.isNullOrBlank()) return null
        val uri = runCatching { URI(url) }.getOrNull() ?: return null
        if (uri.path != PATH || uri.host != runCatching { URI(serverBaseUrl).host }.getOrNull()) return null
        return (uri.rawQuery ?: "").split('&').filter { it.isNotEmpty() }.associate {
            val key = it.substringBefore('=')
            val value = it.substringAfter('=', "")
            URLDecoder.decode(key, "UTF-8") to URLDecoder.decode(value, "UTF-8")
        }
    }

    companion object {
        const val PATH = "/app/connect"
    }
}

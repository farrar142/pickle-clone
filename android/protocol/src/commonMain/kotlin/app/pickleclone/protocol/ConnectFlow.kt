package app.pickleclone.protocol

import kotlin.concurrent.Volatile
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

/** 열려는 연결. [connectionId] 는 「다시 연결」, [actionId] 는 채팅의 연결 카드에서 온 것. */
data class ConnectRequest(val provider: String = GOOGLE, val connectionId: String? = null, val actionId: String? = null, val account: String? = null) {
    companion object {
        const val GOOGLE = "google"
        const val NAVER = "naver"
        const val MICROSOFT = "microsoft"
    }
}

/** [key] 는 이 휴대폰만 가진 비공개 키. */
@Serializable
data class PendingNaverSetup(val userId: String, val taskId: String, val key: String, val actionId: String? = null)

enum class ConnectProblem { Denied, Expired, Failed, Network, NoScope, InUse, WrongAccount, AccessOff, NaverLogin }

/** 입력 화면이 기다리는 네이버 로그인 확인. */
sealed interface NaverAttempt {
    data object Waiting : NaverAttempt
    data object Done : NaverAttempt
    data class Failed(val problem: ConnectProblem) : NaverAttempt
}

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

    /** 마지막으로 시작한 연결의 계정. 실패 창 제목에 쓴다. 새 구글 연결은 앱이 알 수 없어 null. */
    var account: String? = null
        private set

    private val _naver = MutableStateFlow<NaverAttempt?>(null)

    /** 입력 화면이 열려 있는 동안의 확인. 화면을 떠났으면 null 이고 실패는 [problem] 으로 알린다. */
    val naver: StateFlow<NaverAttempt?> = _naver

    private val _mcpRevision = MutableStateFlow(0)

    /** MCP 연결(명세 18 §9)이 바뀔 때마다 오른다. */
    val mcpRevision: StateFlow<Int> = _mcpRevision

    private val _mcpFailed = MutableStateFlow(false)
    val mcpFailed: StateFlow<Boolean> = _mcpFailed

    /** 결과 이벤트를 기다리는 공급자. 동의 화면을 닫고 만 흐름의 실패는 알리지 않는다. */
    @Volatile private var awaiting: String? = null

    /** 설정 맡기기의 비밀번호를 기다리는 중이면 그 작업. */
    fun pendingSetup(): PendingNaverSetup? {
        val saved = store.naverSetup() ?: return null
        val pending = runCatching { WireJson.decodeFromString<PendingNaverSetup>(saved) }.getOrNull()
        return pending?.takeIf { it.userId == sessions.current()?.userId }
    }

    fun keepSetup(taskId: String, key: String, actionId: String?) {
        val userId = sessions.current()?.userId ?: return
        store.setNaverSetup(WireJson.encodeToString(PendingNaverSetup.serializer(), PendingNaverSetup(userId, taskId, key, actionId)))
    }

    fun dropSetup() = store.setNaverSetup(null)

    fun leaveNaver() {
        _naver.value = null
    }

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
        leaveNaver()
        awaiting = null
        account = null
        _mcpFailed.value = false
        _financeFailed.value = false
        store.setConnectVerifier(null)
    }

    /** 이 서버에서 원문을 읽는 모델. 모르면 null. */
    /** 네이버 비밀번호를 보안 서버가 드는 서버인가. 알 수 없으면 null. */
    suspend fun naverNode(): Boolean? = (sessions.authorized { api.connections(it) } as? ApiResult.Ok)?.value?.naverNode

    /** 설정 맡기기를 쓸 수 없거나 알 수 없으면 null. */
    suspend fun naverSetup(): NaverSetupState? = (sessions.authorized { api.connections(it) } as? ApiResult.Ok)?.value?.naverSetup

    /** 서버가 연결을 받는 서비스. 알 수 없으면 비어 있다. */
    suspend fun available(): List<String> = (sessions.authorized { api.connections(it) } as? ApiResult.Ok)?.value?.available.orEmpty()

    suspend fun reader(): String? = (sessions.authorized { api.connections(it) } as? ApiResult.Ok)?.value?.reader

    /** 「동의하고 연결」. 동의 주소를 받아 온다. */
    suspend fun start(request: ConnectRequest): ConnectStart {
        account = request.account
        val verifier = newVerifier()
        store.setConnectVerifier(verifier)
        return when (val r = sessions.authorized { api.startConnect(it, request.provider, AppVerifier.challenge(verifier), request.connectionId, request.actionId) }) {
            is ApiResult.Ok -> ConnectStart.Open(r.value)
            is ApiResult.Failure -> ConnectStart.Failed(r.error?.code.orEmpty())
            is ApiResult.NetworkError -> ConnectStart.Failed(null)
        }
    }

    private val _financeFailed = MutableStateFlow(false)

    /** 금융 계좌의 연결 화면에서 돌아온 것을 마치지 못했다. */
    val financeFailed: StateFlow<Boolean> = _financeFailed

    /** 금융 업체의 연결 화면 주소를 받아 온다. */
    suspend fun startFinance(): ConnectStart {
        _financeFailed.value = false
        val verifier = newVerifier()
        store.setConnectVerifier(verifier)
        return when (val r = sessions.authorized { api.startFinance(it, AppVerifier.challenge(verifier)) }) {
            is ApiResult.Ok -> ConnectStart.Open(r.value)
            is ApiResult.Failure -> ConnectStart.Failed(r.error?.code.orEmpty())
            is ApiResult.NetworkError -> ConnectStart.Failed(null)
        }
    }

    private suspend fun completeFinance(ticket: String, verifier: String) {
        when (sessions.authorized { api.completeFinance(it, ticket, verifier) }) {
            is ApiResult.Ok -> Unit
            is ApiResult.Failure -> _financeFailed.value = true
            is ApiResult.NetworkError -> {
                store.setConnectVerifier(verifier)
                _financeFailed.value = true
            }
        }
    }

    /** OAuth 로 잇는 MCP 서버의 승인 주소를 받아 온다. */
    suspend fun startMcp(serverId: String): ConnectStart {
        _mcpFailed.value = false
        val verifier = newVerifier()
        store.setConnectVerifier(verifier)
        return when (val r = sessions.authorized { api.connectMcp(it, serverId, appChallenge = AppVerifier.challenge(verifier)) }) {
            is ApiResult.Ok -> r.value.url?.let(ConnectStart::Open) ?: ConnectStart.Failed("")
            is ApiResult.Failure -> ConnectStart.Failed(r.error?.code.orEmpty())
            is ApiResult.NetworkError -> ConnectStart.Failed(null)
        }
    }

    /** 직접 추가한 서버의 연결. 로그인 화면을 다녀올 수 있어 새 확인 값을 두고 그 챌린지를 [call] 에 준다. */
    suspend fun startUserMcp(call: suspend (accessToken: String, appChallenge: String) -> ApiResult<McpUserConnect>): ApiResult<McpUserConnect> {
        _mcpFailed.value = false
        val verifier = newVerifier()
        store.setConnectVerifier(verifier)
        return sessions.authorized { call(it, AppVerifier.challenge(verifier)) }
    }

    private suspend fun completeMcp(ticket: String, verifier: String) {
        when (sessions.authorized { api.completeMcp(it, ticket, verifier) }) {
            is ApiResult.Ok -> _mcpRevision.value++
            is ApiResult.Failure -> _mcpFailed.value = true
            is ApiResult.NetworkError -> {
                store.setConnectVerifier(verifier)
                _mcpFailed.value = true
            }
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
        // MCP 의 표와 오류는 `mcp` 앞머리로 온다.
        if (error?.startsWith("mcp_") == true) {
            _mcpFailed.value = true
            return true
        }
        if (error == null && ticket?.startsWith("mcp.") == true) {
            completeMcp(ticket, verifier)
            return true
        }
        // 금융 계좌의 표와 오류는 `fin` 앞머리로 온다.
        if (error?.startsWith("finance_") == true) {
            _financeFailed.value = true
            return true
        }
        if (error == null && ticket?.startsWith("fin.") == true) {
            completeFinance(ticket, verifier)
            return true
        }
        if (error != null || ticket.isNullOrEmpty()) {
            _problem.value = when (error) {
                "access_denied" -> ConnectProblem.Denied
                "state_expired" -> ConnectProblem.Expired
                else -> ConnectProblem.Failed
            }
            return true
        }
        // Microsoft 의 표는 `ms.` 앞머리로 온다.
        val provider = if (ticket.startsWith("ms.")) ConnectRequest.MICROSOFT else ConnectRequest.GOOGLE
        awaiting = provider
        when (val r = sessions.authorized { api.completeConnect(it, provider, ticket, verifier) }) {
            is ApiResult.Ok -> Unit
            is ApiResult.Failure -> {
                awaiting = null
                _problem.value = if (r.status == 404) ConnectProblem.Expired else ConnectProblem.Failed
            }
            is ApiResult.NetworkError -> {
                // 표는 아직 살아 있을 수 있다. 「앱에서 열기」를 다시 누를 수 있게 남긴다.
                awaiting = null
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
    suspend fun connectNaver(request: ConnectRequest, address: String, record: JsonObject, bind: String, setupTaskId: String? = null): ConnectStart.Failed? {
        // 결과 이벤트가 응답보다 먼저 올 수 있다.
        awaiting = ConnectRequest.NAVER
        account = address
        _naver.value = NaverAttempt.Waiting
        val failed = when (val r = sessions.authorized { api.connectNaver(it, address, record, bind, request.connectionId, request.actionId, setupTaskId) }) {
            is ApiResult.Ok -> null
            is ApiResult.Failure -> ConnectStart.Failed(r.error?.code.orEmpty())
            is ApiResult.NetworkError -> ConnectStart.Failed(null)
        }
        if (failed != null) {
            awaiting = null
            _naver.value = null
        }
        return failed
    }

    /** `connection.updated`. [linked] 는 연결 흐름이 끝난 공급자이고, 그 밖의 바뀜에는 없다. */
    fun onUpdated(linked: String? = null) {
        // 다른 연결의 읽기 진행 같은 바뀜을 네이버 로그인 성공으로 보지 않는다.
        if (awaiting == ConnectRequest.NAVER && linked != ConnectRequest.NAVER) return
        awaiting = null
        if (_naver.value == NaverAttempt.Waiting && linked == ConnectRequest.NAVER) _naver.value = NaverAttempt.Done
    }

    /** `connection.failed` 의 `reason` 과 `provider`. */
    fun onFailed(reason: String?, provider: String? = null) {
        val waited = awaiting ?: return
        if (provider != null && provider != waited) return
        awaiting = null
        val problem = when (reason) {
            "no_scope" -> ConnectProblem.NoScope
            "in_use" -> ConnectProblem.InUse
            "wrong_account" -> ConnectProblem.WrongAccount
            "access_off" -> ConnectProblem.AccessOff
            "auth" -> ConnectProblem.NaverLogin
            else -> ConnectProblem.Failed
        }
        if (waited == ConnectRequest.NAVER && _naver.value == NaverAttempt.Waiting) _naver.value = NaverAttempt.Failed(problem) else _problem.value = problem
    }

    private fun connectQuery(url: String?): Map<String, String>? {
        if (url.isNullOrBlank()) return null
        val uri = parseUri(url) ?: return null
        if (uri.path != PATH || uri.host != parseUri(serverBaseUrl)?.host) return null
        return (uri.rawQuery ?: "").split('&').filter { it.isNotEmpty() }.associate {
            val key = it.substringBefore('=')
            val value = it.substringAfter('=', "")
            decodeQueryPart(key) to decodeQueryPart(value)
        }
    }

    companion object {
        const val PATH = "/app/connect"
    }
}

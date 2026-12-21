package kr.co.sandcorp.pickle

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.AppVerifier
import kr.co.sandcorp.pickle.protocol.AuthLink
import kr.co.sandcorp.pickle.protocol.AuthLinkResult
import kr.co.sandcorp.pickle.protocol.Device
import kr.co.sandcorp.pickle.protocol.PickleApi
import kr.co.sandcorp.pickle.protocol.Provider
import kr.co.sandcorp.pickle.protocol.RedeemRequest
import kr.co.sandcorp.pickle.protocol.SessionManager
import kr.co.sandcorp.pickle.protocol.SessionStore

data class InstallInfo(val deviceId: String, val model: String, val appVersion: String)

/** 화면에 띄울 오류. 문구는 UI 가 strings.xml 에서 고른다. */
enum class UiError {
    InviteInvalid,
    InviteUsed,
    RateLimited,
    Network,
    InviteRequired,
    AccessDenied,
    LoginExpired,
    LoginFailed,
}

sealed interface Screen {
    data object Loading : Screen

    data class Invite(val error: UiError? = null, val busy: Boolean = false) : Screen

    /** `inviteToken` 이 없으면 「이미 가입했어요」로 들어온 로그인. */
    data class Login(val inviteToken: String?, val error: UiError? = null, val busy: Boolean = false) : Screen

    /** 로그인이 끝났다. 온보딩 단계별 화면은 이 위에서 이어진다. */
    data class SignedIn(val onboardingStep: String) : Screen
}

sealed interface Effect {
    /** Custom Tabs 로 연다. */
    data class OpenUrl(val url: String) : Effect
}

/** 초대 코드 → 로그인 → 세션 저장까지의 흐름. 안드로이드에 기대지 않아 JVM 에서 시험한다. */
class AppController(
    private val api: PickleApi,
    private val sessions: SessionManager,
    private val store: SessionStore,
    private val install: InstallInfo,
    private val serverBaseUrl: String,
    private val scope: CoroutineScope,
    private val newVerifier: () -> String = AppVerifier::newVerifier,
) {
    private val _screen = MutableStateFlow<Screen>(Screen.Loading)
    val screen: StateFlow<Screen> = _screen

    private val _effects = Channel<Effect>(Channel.BUFFERED)
    val effects = _effects.receiveAsFlow()

    /** 앱을 열 때. 저장된 세션이 있으면 서버 단계에서 이어 가고, 없으면 초대 코드 화면. */
    suspend fun start() {
        if (sessions.current() == null) {
            _screen.value = Screen.Invite()
            return
        }
        _screen.value = Screen.Loading
        enterSignedIn()
    }

    suspend fun submitInvite(code: String) {
        _screen.value = Screen.Invite(busy = true)
        _screen.value = when (val r = api.checkInvite(code.trim(), install.deviceId)) {
            is ApiResult.Ok -> Screen.Login(inviteToken = r.value.inviteToken)
            is ApiResult.Failure -> Screen.Invite(error = inviteError(r.error?.code))
            is ApiResult.NetworkError -> Screen.Invite(error = UiError.Network)
        }
    }

    /** 「이미 가입했어요」: 코드 없이 로그인 화면으로. */
    fun haveAccount() {
        _screen.value = Screen.Login(inviteToken = null)
    }

    fun backToInvite() {
        _screen.value = Screen.Invite()
    }

    fun chooseProvider(provider: Provider) {
        val cur = _screen.value as? Screen.Login ?: return
        val verifier = newVerifier()
        store.setPendingVerifier(verifier)
        _effects.trySend(Effect.OpenUrl(api.startUrl(provider, AppVerifier.challenge(verifier), cur.inviteToken)))
    }

    /** App Link 로 돌아왔을 때(또는 `/app/ticket` 페이지의 「앱에서 열기」). 로그인 복귀 주소가 아니면 무시한다. */
    suspend fun onLink(url: String?) {
        when (val link = AuthLink.parse(url, serverBaseUrl)) {
            AuthLinkResult.NotAuthLink -> Unit
            AuthLinkResult.MissingTicket -> failLogin(UiError.LoginFailed)
            is AuthLinkResult.Error -> {
                store.setPendingVerifier(null)
                if (link.code == "invite_required") {
                    _screen.value = Screen.Invite(error = UiError.InviteRequired)
                } else {
                    failLogin(loginError(link.code))
                }
            }
            is AuthLinkResult.Ticket -> redeem(link.ticket)
        }
    }

    private suspend fun redeem(ticket: String) {
        val verifier = store.pendingVerifier()
        if (verifier == null) {
            failLogin(UiError.LoginExpired)
            return
        }
        val previous = _screen.value as? Screen.Login
        _screen.value = (previous ?: Screen.Login(null)).copy(busy = true, error = null)
        val res = api.redeem(RedeemRequest(ticket, verifier, Device(install.deviceId, install.model, install.appVersion)))
        when (res) {
            is ApiResult.Ok -> {
                store.setPendingVerifier(null)
                sessions.signIn(res.value)
                _screen.value = Screen.SignedIn(res.value.user.onboardingStep)
            }
            is ApiResult.Failure -> {
                store.setPendingVerifier(null)
                failLogin(UiError.LoginExpired)
            }
            is ApiResult.NetworkError -> failLogin(UiError.Network, keepVerifier = true)
        }
    }

    private suspend fun enterSignedIn() {
        when (val me = sessions.authorized { api.me(it) }) {
            is ApiResult.Ok -> _screen.value = Screen.SignedIn(me.value.onboardingStep)
            is ApiResult.Failure -> {
                // 세션이 더는 안 된다(갱신 토큰이 거부돼 저장소가 비었다).
                if (sessions.current() == null) _screen.value = Screen.Invite() else _screen.value = Screen.Login(null, UiError.LoginFailed)
            }
            is ApiResult.NetworkError -> _screen.value = Screen.Login(null, UiError.Network)
        }
    }

    private fun failLogin(error: UiError, keepVerifier: Boolean = false) {
        if (!keepVerifier) store.setPendingVerifier(null)
        val prev = _screen.value as? Screen.Login
        _screen.value = Screen.Login(prev?.inviteToken, error)
    }

    private fun inviteError(code: String?) = when (code) {
        "invite_used" -> UiError.InviteUsed
        "rate_limited" -> UiError.RateLimited
        else -> UiError.InviteInvalid
    }

    private fun loginError(code: String) = when (code) {
        "access_denied" -> UiError.AccessDenied
        "state_expired" -> UiError.LoginExpired
        else -> UiError.LoginFailed
    }

    /** UI 가 코루틴 범위 없이 부를 때 쓰는 편의. */
    fun launch(block: suspend AppController.() -> Unit) {
        scope.launch { block() }
    }
}

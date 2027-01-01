package app.pickleclone

import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.BackupCodes
import app.pickleclone.protocol.LoginRequestInfo
import app.pickleclone.protocol.MfaStatus
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.TotpSetup
import app.pickleclone.protocol.WireJson
import app.pickleclone.protocol.answerLoginRequest
import app.pickleclone.protocol.defaultFactor
import app.pickleclone.protocol.deletePasskey
import app.pickleclone.protocol.factorOff
import app.pickleclone.protocol.loginRequests
import app.pickleclone.protocol.mfaStatus
import app.pickleclone.protocol.newBackupCodes
import app.pickleclone.protocol.passkeyRegisterOptions
import app.pickleclone.protocol.registerPasskey
import app.pickleclone.protocol.smsFactorOn
import app.pickleclone.protocol.totpConfirm
import app.pickleclone.protocol.totpSetup
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

data class TwoStepState(
    /** null 이면 아직 모르거나 2단계가 없는 옛 서버다. */
    val status: MfaStatus? = null,
    /** 인증 앱을 등록하는 중. */
    val setup: TotpSetup? = null,
    /** 새 복구 코드. 한 번만 보인다. */
    val codes: List<String>? = null,
    /** 인증 앱은 켜졌는데 복구 코드를 받지 못했다. */
    val codesLost: Boolean = false,
    val busy: Boolean = false,
    val error: EmailError? = null,
    val reauth: Boolean = false,
    /** 새 기기가 보낸 로그인 요청. */
    val requests: List<LoginRequestInfo> = emptyList(),
    val requestError: EmailError? = null,
)

/** 로그인한 계정의 2단계 인증·패스키·로그인 요청(명세 21 §16.25). 비밀 키와 코드는 화면과 메모리에만 있다. */
class TwoStep(private val api: PickleApi, private val sessions: SessionManager) {
    private val _state = MutableStateFlow(TwoStepState())
    val state: StateFlow<TwoStepState> = _state.asStateFlow()

    suspend fun refresh() {
        when (val r = sessions.authorized { api.mfaStatus(it) }) {
            is ApiResult.Ok -> _state.value = _state.value.copy(status = r.value)
            is ApiResult.Failure -> _state.value = _state.value.copy(status = null)
            is ApiResult.NetworkError -> Unit
        }
    }

    /** 설정 화면의 처음으로. */
    fun close() {
        _state.value = _state.value.copy(setup = null, codes = null, codesLost = false, error = null, reauth = false)
    }

    fun clear() {
        _state.value = TwoStepState()
    }

    suspend fun startTotp() = act({ api.totpSetup(it) }) { _state.value = _state.value.copy(setup = it) }

    suspend fun confirmTotp(code: String) {
        if (_state.value.busy) return
        // 첫 수단일 때만 복구 코드가 함께 온다.
        val first = _state.value.status?.sms != true
        act({ api.totpConfirm(it, code.filterNot(Char::isWhitespace)) }, ::show)
        if (_state.value.setup == null || _state.value.error == null) return
        // 답을 받지 못했어도 서버에는 켜졌을 수 있다.
        refresh()
        if (_state.value.status?.totp == true) _state.value = _state.value.copy(setup = null, error = null, reauth = false, codesLost = first)
    }

    suspend fun smsOn() = act({ api.smsFactorOn(it) }, ::show)

    suspend fun turnOff(factor: String) = act({ api.factorOff(it, factor) }) {}

    suspend fun chooseDefault(method: String) = act({ api.defaultFactor(it, method) }) {}

    suspend fun newCodes() = act({ api.newBackupCodes(it) }, ::show)

    suspend fun addPasskey(passkeys: Passkeys, name: String) {
        var options: String? = null
        act({ api.passkeyRegisterOptions(it) }) { options = it }
        val made = options?.let { passkeys.create(it) } ?: return
        act({ api.registerPasskey(it, name, WireJson.parseToJsonElement(made)) }) {}
    }

    suspend fun removePasskey(id: String) = act({ api.deletePasskey(it, id) }) {}

    suspend fun refreshRequests() {
        val r = sessions.authorized { api.loginRequests(it) }
        if (r is ApiResult.Ok) _state.value = _state.value.copy(requests = r.value.requests)
    }

    /** 창을 닫았다. 요청은 그대로라 앱이 다시 앞에 오면 또 묻는다. */
    fun dismissRequests() {
        _state.value = _state.value.copy(requests = emptyList(), requestError = null)
    }

    suspend fun answer(id: String, approve: Boolean) {
        _state.value = _state.value.copy(requestError = null)
        val r = sessions.authorized { api.answerLoginRequest(it, id, approve) }
        // 404 는 이미 끝난 요청이다. 그 밖에 못 보냈으면 창을 두고 알린다.
        _state.value = if (r is ApiResult.Ok || (r as? ApiResult.Failure)?.error?.code == "not_found") {
            _state.value.copy(requests = _state.value.requests.filterNot { it.id == id })
        } else {
            _state.value.copy(requestError = EmailError((r as? ApiResult.Failure)?.let { it.error?.message.orEmpty() }))
        }
    }

    private fun show(result: BackupCodes) {
        _state.value = _state.value.copy(setup = null, codes = result.backupCodes)
    }

    private suspend fun <T> act(call: suspend (String) -> ApiResult<T>, done: (T) -> Unit) {
        if (_state.value.busy) return
        _state.value = _state.value.copy(busy = true, codesLost = false, error = null, reauth = false)
        val r = sessions.authorized(call)
        if (r is ApiResult.Ok) {
            done(r.value)
            _state.value = _state.value.copy(busy = false)
            refresh()
        } else {
            val failure = r as? ApiResult.Failure
            _state.value = _state.value.copy(
                busy = false,
                error = EmailError(failure?.let { it.error?.message.orEmpty() }),
                reauth = failure?.error?.code == "reauth_required",
            )
        }
    }
}

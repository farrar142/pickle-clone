package app.pickleclone

import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.Device
import app.pickleclone.protocol.PasswordRequest
import app.pickleclone.protocol.PasswordResponse
import app.pickleclone.protocol.PasswordStatus
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.SessionStore
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** 「나의 피클」 → 「로그인」의 한 화면. */
sealed interface AccountStep {
    data object Menu : AccountStep
    data object ChangePassword : AccountStep
    data object NewCodes : AccountStep
    data object AddAddress : AccountStep
    data class AddCode(val email: String, val flowId: String) : AccountStep

    /** 새 복구 코드. 한 번만 보인다. */
    data class Codes(val codes: List<String>) : AccountStep
}

data class AccountState(
    /** null 이면 아직 모르거나 이 서버에 이메일 로그인이 없다. */
    val status: PasswordStatus? = null,
    val step: AccountStep = AccountStep.Menu,
    val busy: Boolean = false,
    val error: EmailError? = null,
    /** 5분 안의 로그인이 필요해 거절됐다. */
    val reauth: Boolean = false,
)

/** 로그인한 계정의 이메일 로그인(명세 09 §5·§9). 비밀번호와 코드는 화면과 메모리에만 있다. */
class AccountLogin(
    private val api: PickleApi,
    private val sessions: SessionManager,
    private val store: SessionStore,
    private val server: String,
    private val device: () -> Device,
) {
    private val _state = MutableStateFlow(AccountState())
    val state: StateFlow<AccountState> = _state.asStateFlow()

    /** 서버가 이메일 로그인을 안 하면(404) 줄이 없다. 못 닿았으면 알던 대로 둔다. */
    suspend fun refresh() {
        when (val r = sessions.authorized { api.passwordStatus(it) }) {
            is ApiResult.Ok -> _state.value = _state.value.copy(status = r.value)
            is ApiResult.Failure -> _state.value = _state.value.copy(status = null)
            is ApiResult.NetworkError -> Unit
        }
    }

    fun open(step: AccountStep) {
        _state.value = _state.value.copy(step = step, error = null, reauth = false)
    }

    fun clear() {
        _state.value = AccountState()
    }

    suspend fun changePassword(current: String, new: String) =
        send("change", PasswordRequest(device(), currentPassword = current, password = new)) { AccountStep.Codes(it.recoveryCodes) }

    suspend fun newCodes(password: String) =
        send("recovery-codes", PasswordRequest(device(), password = password)) { AccountStep.Codes(it.recoveryCodes) }

    suspend fun sendAddCode(email: String) =
        send("add", PasswordRequest(device(), email = email.trim())) { r -> r.flowId?.let { AccountStep.AddCode(email.trim(), it) } }

    suspend fun add(code: String, password: String) {
        val step = _state.value.step as? AccountStep.AddCode ?: return
        send("add/verify", PasswordRequest(device(), flowId = step.flowId, code = code.filterNot(Char::isWhitespace), password = password)) {
            AccountStep.Codes(it.recoveryCodes)
        }
    }

    private suspend fun send(path: String, request: PasswordRequest, next: (PasswordResponse) -> AccountStep?) {
        val before = _state.value
        if (before.busy) return
        _state.value = before.copy(busy = true, error = null, reauth = false)
        val r = sessions.authorized { api.password(path, request, it) }
        val body = (r as? ApiResult.Ok)?.value
        val step = body?.let(next)
        if (step == null) {
            val failure = r as? ApiResult.Failure
            _state.value = before.copy(
                busy = false,
                error = EmailError(failure?.let { it.error?.message.orEmpty() }),
                reauth = failure?.error?.code == "reauth_required",
            )
            return
        }
        body.trustToken?.let { store.setTrustToken(server, it) }
        _state.value = before.copy(step = step, busy = false, error = null, reauth = false)
        if (step is AccountStep.Codes) refresh()
    }
}

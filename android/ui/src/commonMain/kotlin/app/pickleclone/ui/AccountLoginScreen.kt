package app.pickleclone.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import org.jetbrains.compose.resources.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import app.pickleclone.AccountLogin
import app.pickleclone.AccountStep
import app.pickleclone.designsystem.AskBadge
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.RecoveryCodes
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.account_add_email
import app.pickleclone.ui.resources.account_change_password
import app.pickleclone.ui.resources.account_codes_left
import app.pickleclone.ui.resources.account_current_password
import app.pickleclone.ui.resources.account_email_login
import app.pickleclone.ui.resources.account_new_codes
import app.pickleclone.ui.resources.account_new_codes_warning
import app.pickleclone.ui.resources.account_sign_in_again
import app.pickleclone.ui.resources.email_code
import app.pickleclone.ui.resources.email_code_sent
import app.pickleclone.ui.resources.email_codes_title
import app.pickleclone.ui.resources.email_codes_warning
import app.pickleclone.ui.resources.email_new_password
import app.pickleclone.ui.resources.email_password
import app.pickleclone.ui.resources.email_password_help
import app.pickleclone.ui.resources.email_saved
import app.pickleclone.ui.resources.email_send_code
import app.pickleclone.ui.resources.error_network
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.StringResource

/** 「로그인」 화면과 「다시 로그인」(로그아웃). null 이면 줄이 없다. */
data class AccountLoginUi(val login: AccountLogin, val signInAgain: () -> Unit)

val LocalAccountLogin = staticCompositionLocalOf<AccountLoginUi?> { null }

/** 남은 복구 코드가 이만큼이면 배지로 알린다. */
const val FEW_RECOVERY_CODES = 2

@Composable
fun FewCodesBadge(left: Int) = AskBadge(stringResource(Res.string.account_codes_left, left))

@Composable
fun AccountLoginPage(ui: AccountLoginUi) {
    val login = ui.login
    val state by login.state.collectAsState()
    val scope = rememberCoroutineScope()
    val returns = LocalSignInReturn.current
    val status = state.status ?: return
    val step = state.step
    BackHandler(enabled = step != AccountStep.Menu) { login.open(AccountStep.Menu) }
    // 화면을 나가면 처음 줄부터다. 복구 코드를 남겨 두지 않는다.
    DisposableEffect(login) { onDispose { login.open(AccountStep.Menu) } }
    if (step != AccountStep.Menu) CaptureBlock()
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        if (step == AccountStep.Menu) {
            val email = status.email
            if (email == null) {
                ListRow(stringResource(Res.string.account_add_email), onClick = { login.open(AccountStep.AddAddress) })
            } else {
                ListRow(stringResource(Res.string.account_email_login), detail = email)
                ListRow(stringResource(Res.string.account_change_password), onClick = { login.open(AccountStep.ChangePassword) })
                val left = status.recoveryCodesLeft
                ListRow(
                    stringResource(Res.string.account_new_codes),
                    detail = if (left > FEW_RECOVERY_CODES) stringResource(Res.string.account_codes_left, left) else null,
                    below = if (left <= FEW_RECOVERY_CODES) ({ FewCodesBadge(left) }) else null,
                    onClick = { login.open(AccountStep.NewCodes) },
                )
            }
            return@Column
        }
        Column(
            Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        ) {
            val busy = state.busy
            val error: @Composable () -> Unit = {
                state.error?.let { ErrorBox(it.message ?: stringResource(Res.string.error_network)) }
                if (state.reauth) PickleButton(stringResource(Res.string.account_sign_in_again), {
                    returns?.keep(MY_LOGIN_PAGE)
                    ui.signInAgain()
                }, Modifier.fillMaxWidth(), ButtonKind.Outline)
                if (busy) Progress()
            }
            val confirm: @Composable (StringResource, Boolean, () -> Unit) -> Unit = { label, ready, onClick ->
                PickleButton(stringResource(label), onClick, Modifier.fillMaxWidth(), enabled = ready && !busy)
            }
            when (step) {
                AccountStep.ChangePassword -> {
                    var current by remember { mutableStateOf("") }
                    var new by remember { mutableStateOf("") }
                    val ready = current.isNotEmpty() && new.isNotEmpty()
                    val submit: () -> Unit = { if (ready) scope.launch { login.changePassword(current, new) } }
                    SecretField(current, { current = it }, stringResource(Res.string.account_current_password), ContentType.Password, onDone = submit)
                    SecretField(new, { new = it }, stringResource(Res.string.email_new_password), ContentType.NewPassword, stringResource(Res.string.email_password_help), submit)
                    error()
                    confirm(Res.string.account_change_password, ready, submit)
                }
                AccountStep.NewCodes -> {
                    var password by remember { mutableStateOf("") }
                    val submit: () -> Unit = { if (password.isNotEmpty()) scope.launch { login.newCodes(password) } }
                    Text(stringResource(Res.string.account_new_codes_warning), style = MaterialTheme.typography.bodyMedium)
                    SecretField(password, { password = it }, stringResource(Res.string.account_current_password), ContentType.Password, onDone = submit)
                    error()
                    confirm(Res.string.account_new_codes, password.isNotEmpty(), submit)
                }
                AccountStep.AddAddress -> {
                    var email by remember { mutableStateOf("") }
                    val submit: () -> Unit = { if (email.isNotBlank()) scope.launch { login.sendAddCode(email) } }
                    AddressField(email, { email = it }, ImeAction.Done, submit)
                    error()
                    confirm(Res.string.email_send_code, email.isNotBlank(), submit)
                }
                is AccountStep.AddCode -> {
                    var code by remember { mutableStateOf("") }
                    var password by remember { mutableStateOf("") }
                    val ready = code.isNotBlank() && password.isNotEmpty()
                    val submit: () -> Unit = { if (ready) scope.launch { login.add(code, password) } }
                    Text(stringResource(Res.string.email_code_sent, step.email), style = MaterialTheme.typography.bodyMedium)
                    PickleField(
                        value = code,
                        onValueChange = { code = it },
                        label = stringResource(Res.string.email_code),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Next),
                        keyboardActions = KeyboardActions(),
                    )
                    SecretField(password, { password = it }, stringResource(Res.string.email_password), ContentType.NewPassword, stringResource(Res.string.email_password_help), submit)
                    error()
                    confirm(Res.string.account_add_email, ready, submit)
                }
                is AccountStep.Codes -> {
                    Text(stringResource(Res.string.email_codes_title), style = MaterialTheme.typography.titleLarge)
                    Text(stringResource(Res.string.email_codes_warning), style = MaterialTheme.typography.bodyMedium)
                    RecoveryCodes(step.codes)
                    confirm(Res.string.email_saved, true) { login.open(AccountStep.Menu) }
                }
                AccountStep.Menu -> Unit
            }
        }
    }
}

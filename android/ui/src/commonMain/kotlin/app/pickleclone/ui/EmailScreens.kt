package app.pickleclone.ui

import app.pickleclone.ui.resources.passkey_login
import app.pickleclone.ui.resources.login_phone
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import app.pickleclone.EmailError
import app.pickleclone.EmailStep
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.RecoveryCodes
import app.pickleclone.protocol.LoginButton
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.email_address
import app.pickleclone.ui.resources.email_address_title
import app.pickleclone.ui.resources.email_back
import app.pickleclone.ui.resources.email_code
import app.pickleclone.ui.resources.email_code_sent
import app.pickleclone.ui.resources.email_code_title
import app.pickleclone.ui.resources.email_codes_title
import app.pickleclone.ui.resources.email_codes_warning
import app.pickleclone.ui.resources.email_key_taken
import app.pickleclone.ui.resources.email_forgot
import app.pickleclone.ui.resources.email_hide_password
import app.pickleclone.ui.resources.email_login
import app.pickleclone.ui.resources.email_mail_failed
import app.pickleclone.ui.resources.email_new_password
import app.pickleclone.ui.resources.email_new_password_title
import app.pickleclone.ui.resources.email_password
import app.pickleclone.ui.resources.email_password_help
import app.pickleclone.ui.resources.email_recovery_code
import app.pickleclone.ui.resources.email_recovery_title
import app.pickleclone.ui.resources.email_resend
import app.pickleclone.ui.resources.email_reset_sent
import app.pickleclone.ui.resources.email_reset_title
import app.pickleclone.ui.resources.email_saved
import app.pickleclone.ui.resources.email_send_code
import app.pickleclone.ui.resources.email_show_password
import app.pickleclone.ui.resources.email_signup
import app.pickleclone.ui.resources.email_use_recovery
import app.pickleclone.ui.resources.invite_confirm
import app.pickleclone.ui.resources.login_title
import org.jetbrains.compose.resources.stringResource

/** 이메일·비밀번호 로그인. 외부 로그인 버튼은 아래. `onSignup` 이 null 이면 가입할 수 없는 자리다. */
@Composable
fun EmailLoginScreen(
    error: String?,
    busy: Boolean,
    buttons: List<LoginButton>,
    onLogin: (String, String) -> Unit,
    onSignup: (() -> Unit)?,
    onForgot: () -> Unit,
    onProvider: (String) -> Unit,
    onBack: () -> Unit,
    onPasskey: (() -> Unit)? = null,
    onPhone: (() -> Unit)? = null,
) {
    BackHandler(onBack = onBack)
    var email by rememberSaveable { mutableStateOf("") }
    // 비밀번호는 저장 상태에 남기지 않는다.
    var password by remember { mutableStateOf("") }
    val ready = !busy && email.isNotBlank() && password.isNotEmpty()
    val submit = { if (ready) onLogin(email, password) }
    CaptureBlock()
    // 키보드가 떠 있으면 버튼 묶음이 입력 칸을 가리지 않게 「로그인」만 남긴다.
    val typing = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    IntroScreen(
        dock = {
            // 키보드가 떠 있으면 본문 끝의 오류는 가려지므로 버튼 위에 둔다.
            if (typing && error != null) ErrorBox(error)
            PickleButton(stringResource(Res.string.email_login), { submit() }, Modifier.fillMaxWidth(), enabled = ready)
            if (!typing) {
                if (onSignup != null) PickleButton(stringResource(Res.string.email_signup), onSignup, Modifier.fillMaxWidth(), ButtonKind.Outline, !busy)
                if (onPasskey != null) PickleButton(stringResource(Res.string.passkey_login), onPasskey, Modifier.fillMaxWidth(), ButtonKind.Outline, !busy)
                buttons.forEach { b -> PickleButton(providerLabel(b), { onProvider(b.id) }, Modifier.fillMaxWidth(), ButtonKind.Outline, !busy) }
                if (onPhone != null) PickleButton(stringResource(Res.string.login_phone), onPhone, Modifier.fillMaxWidth(), ButtonKind.Outline, !busy)
                PickleButton(stringResource(Res.string.email_back), onBack, Modifier.fillMaxWidth(), ButtonKind.Text, !busy)
            }
        },
    ) {
        Text(stringResource(Res.string.login_title), style = MaterialTheme.typography.headlineMedium)
        AddressField(email, { email = it }, ImeAction.Next)
        SecretField(password, { password = it }, stringResource(Res.string.email_password), ContentType.Password, onDone = { submit() })
        PickleButton(stringResource(Res.string.email_forgot), onForgot, Modifier, ButtonKind.Text, !busy)
        if (!typing && error != null) ErrorBox(error)
        if (busy) Progress()
    }
}

/** 가입·새 기기 확인의 단계 화면. */
@Composable
fun EmailStepScreen(
    step: EmailStep,
    error: String?,
    busy: Boolean,
    onAddress: (String) -> Unit,
    onCode: (String) -> Unit,
    onRecoveryCode: (String) -> Unit,
    onResend: () -> Unit,
    onPassword: (String) -> Unit,
    onReset: (code: String, password: String, recovery: Boolean) -> Unit,
    onSaved: () -> Unit,
    onBack: () -> Unit,
) {
    // 복구 코드 화면에서는 뒤로 가지 않는다: 다시 볼 수 없다.
    BackHandler { if (step !is EmailStep.Recovery) onBack() }
    when (step) {
        EmailStep.Address -> {
            var email by rememberSaveable { mutableStateOf("") }
            val submit = { if (!busy && email.isNotBlank()) onAddress(email) }
            StepFrame(stringResource(Res.string.email_address_title), error, busy, stringResource(Res.string.email_send_code), !busy && email.isNotBlank(), { submit() }, onBack) {
                AddressField(email, { email = it }, ImeAction.Done) { submit() }
            }
        }
        is EmailStep.SignupCode -> CodeStep(step.email, error, busy, onCode, onBack, secondary = stringResource(Res.string.email_resend) to onResend)
        is EmailStep.DeviceCode -> {
            var recovery by rememberSaveable { mutableStateOf(!step.mail) }
            if (recovery) {
                var code by remember { mutableStateOf("") }
                val submit = { if (!busy && code.isNotBlank()) onRecoveryCode(code) }
                StepFrame(stringResource(Res.string.email_recovery_title), error, busy, stringResource(Res.string.invite_confirm), !busy && code.isNotBlank(), { submit() }, onBack) {
                    if (!step.mail) ErrorBox(stringResource(Res.string.email_mail_failed))
                    PickleField(
                        value = code,
                        onValueChange = { code = it },
                        label = stringResource(Res.string.email_recovery_code),
                        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                        keyboardActions = KeyboardActions(onDone = { submit() }),
                    )
                }
            } else {
                CodeStep(step.email, error, busy, onCode, onBack, secondary = stringResource(Res.string.email_use_recovery) to { recovery = true })
            }
        }
        is EmailStep.NewPassword -> {
            var password by remember { mutableStateOf("") }
            val submit = { if (!busy && password.isNotEmpty()) onPassword(password) }
            CaptureBlock()
            StepFrame(stringResource(Res.string.email_new_password_title), error, busy, stringResource(Res.string.invite_confirm), !busy && password.isNotEmpty(), { submit() }, onBack) {
                SecretField(password, { password = it }, stringResource(Res.string.email_password), ContentType.NewPassword, help = stringResource(Res.string.email_password_help), onDone = { submit() })
            }
        }
        EmailStep.ResetAddress -> {
            var email by rememberSaveable { mutableStateOf("") }
            val submit = { if (!busy && email.isNotBlank()) onAddress(email) }
            StepFrame(stringResource(Res.string.email_reset_title), error, busy, stringResource(Res.string.email_send_code), !busy && email.isNotBlank(), { submit() }, onBack) {
                AddressField(email, { email = it }, ImeAction.Done) { submit() }
            }
        }
        is EmailStep.Reset -> {
            var recovery by rememberSaveable { mutableStateOf(!step.mail) }
            var code by rememberSaveable(recovery) { mutableStateOf("") }
            var password by remember { mutableStateOf("") }
            val ready = !busy && code.isNotBlank() && password.isNotEmpty()
            val submit = { if (ready) onReset(code, password, recovery) }
            CaptureBlock()
            val secondary = if (recovery) null else stringResource(Res.string.email_use_recovery) to { recovery = true }
            StepFrame(stringResource(Res.string.email_reset_title), error, busy, stringResource(Res.string.invite_confirm), ready, { submit() }, onBack, secondary) {
                if (!step.mail) {
                    ErrorBox(stringResource(Res.string.email_mail_failed))
                } else if (!recovery) {
                    // 가입하지 않은 주소도 같은 답이라 「보냈어요」라고 단정하지 않는다.
                    Text(stringResource(Res.string.email_reset_sent, step.email), style = MaterialTheme.typography.bodyMedium)
                    PickleButton(stringResource(Res.string.email_resend), onResend, Modifier, ButtonKind.Text, !busy)
                }
                PickleField(
                    value = code,
                    onValueChange = { code = it },
                    label = stringResource(if (recovery) Res.string.email_recovery_code else Res.string.email_code),
                    keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = if (recovery) KeyboardType.Password else KeyboardType.Number, imeAction = ImeAction.Next),
                )
                SecretField(password, { password = it }, stringResource(Res.string.email_new_password), ContentType.NewPassword, help = stringResource(Res.string.email_password_help), onDone = { submit() })
            }
        }
        is EmailStep.Recovery -> {
            CaptureBlock()
            IntroScreen(dock = { PickleButton(stringResource(Res.string.email_saved), onSaved, Modifier.fillMaxWidth(), enabled = !busy) }) {
                Text(stringResource(Res.string.email_codes_title), style = MaterialTheme.typography.headlineMedium)
                Text(stringResource(Res.string.email_codes_warning), style = MaterialTheme.typography.bodyMedium)
                RecoveryCodes(step.codes)
                if (step.keyTaken) Text(stringResource(Res.string.email_key_taken), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
                if (busy) Progress()
            }
        }
    }
}

@Composable
private fun CodeStep(email: String, error: String?, busy: Boolean, onCode: (String) -> Unit, onBack: () -> Unit, secondary: Pair<String, () -> Unit>) {
    var code by rememberSaveable { mutableStateOf("") }
    val submit = { if (!busy && code.isNotBlank()) onCode(code) }
    StepFrame(stringResource(Res.string.email_code_title), error, busy, stringResource(Res.string.invite_confirm), !busy && code.isNotBlank(), { submit() }, onBack, secondary) {
        Text(stringResource(Res.string.email_code_sent, email), style = MaterialTheme.typography.bodyMedium)
        PickleField(
            value = code,
            onValueChange = { code = it },
            label = stringResource(Res.string.email_code),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { submit() }),
        )
    }
}

@Composable
internal fun StepFrame(
    title: String,
    error: String?,
    busy: Boolean,
    confirm: String,
    enabled: Boolean,
    onConfirm: () -> Unit,
    onBack: () -> Unit,
    secondary: Pair<String, () -> Unit>? = null,
    content: @Composable () -> Unit,
) {
    IntroScreen(
        dock = {
            PickleButton(confirm, onConfirm, Modifier.fillMaxWidth(), enabled = enabled)
            if (secondary != null) PickleButton(secondary.first, secondary.second, Modifier.fillMaxWidth(), ButtonKind.Text, !busy)
            PickleButton(stringResource(Res.string.email_back), onBack, Modifier.fillMaxWidth(), ButtonKind.Text, !busy)
        },
    ) {
        Text(title, style = MaterialTheme.typography.headlineMedium)
        content()
        if (error != null) ErrorBox(error)
        if (busy) Progress()
    }
}

@Composable
internal fun AddressField(value: String, onValueChange: (String) -> Unit, imeAction: ImeAction, onDone: () -> Unit = {}) {
    PickleField(
        value = value,
        onValueChange = onValueChange,
        label = stringResource(Res.string.email_address),
        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Email, imeAction = imeAction),
        keyboardActions = KeyboardActions(onDone = { onDone() }),
        inputModifier = Modifier.semantics { contentType = ContentType.EmailAddress },
    )
}

@Composable
internal fun SecretField(value: String, onValueChange: (String) -> Unit, label: String, type: ContentType, help: String? = null, onDone: () -> Unit) {
    var shown by remember { mutableStateOf(false) }
    PickleField(
        value = value,
        onValueChange = onValueChange,
        label = label,
        help = help,
        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { onDone() }),
        inputModifier = Modifier.semantics { contentType = type },
        visualTransformation = if (shown) VisualTransformation.None else PasswordVisualTransformation(),
    )
    PickleButton(stringResource(if (shown) Res.string.email_hide_password else Res.string.email_show_password), { shown = !shown }, Modifier, ButtonKind.Text)
}

package app.pickleclone.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import app.pickleclone.EmailError
import app.pickleclone.EmailStep
import app.pickleclone.R
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.protocol.LoginButton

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
) {
    BackHandler(onBack = onBack)
    var email by rememberSaveable { mutableStateOf("") }
    // 비밀번호는 저장 상태에 남기지 않는다.
    var password by remember { mutableStateOf("") }
    val ready = !busy && email.isNotBlank() && password.isNotEmpty()
    val submit = { if (ready) onLogin(email, password) }
    CaptureBlock()
    IntroScreen(
        dock = {
            PickleButton(stringResource(R.string.email_login), { submit() }, Modifier.fillMaxWidth(), enabled = ready)
            if (onSignup != null) PickleButton(stringResource(R.string.email_signup), onSignup, Modifier.fillMaxWidth(), ButtonKind.Outline, !busy)
            buttons.forEach { b -> PickleButton(b.label, { onProvider(b.id) }, Modifier.fillMaxWidth(), ButtonKind.Outline, !busy) }
            PickleButton(stringResource(R.string.email_back), onBack, Modifier.fillMaxWidth(), ButtonKind.Text, !busy)
        },
    ) {
        Text(stringResource(R.string.login_title), style = MaterialTheme.typography.headlineMedium)
        AddressField(email, { email = it }, ImeAction.Next)
        SecretField(password, { password = it }, stringResource(R.string.email_password), ContentType.Password, onDone = { submit() })
        PickleButton(stringResource(R.string.email_forgot), onForgot, Modifier, ButtonKind.Text, !busy)
        if (error != null) ErrorBox(error)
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
            StepFrame(stringResource(R.string.email_address_title), error, busy, stringResource(R.string.email_send_code), !busy && email.isNotBlank(), { submit() }, onBack) {
                AddressField(email, { email = it }, ImeAction.Done) { submit() }
            }
        }
        is EmailStep.SignupCode -> CodeStep(step.email, error, busy, onCode, onBack, secondary = stringResource(R.string.email_resend) to onResend)
        is EmailStep.DeviceCode -> {
            var recovery by rememberSaveable { mutableStateOf(!step.mail) }
            if (recovery) {
                var code by remember { mutableStateOf("") }
                val submit = { if (!busy && code.isNotBlank()) onRecoveryCode(code) }
                StepFrame(stringResource(R.string.email_recovery_title), error, busy, stringResource(R.string.invite_confirm), !busy && code.isNotBlank(), { submit() }, onBack) {
                    if (!step.mail) ErrorBox(stringResource(R.string.email_mail_failed))
                    PickleField(
                        value = code,
                        onValueChange = { code = it },
                        label = stringResource(R.string.email_recovery_code),
                        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                        keyboardActions = KeyboardActions(onDone = { submit() }),
                    )
                }
            } else {
                CodeStep(step.email, error, busy, onCode, onBack, secondary = stringResource(R.string.email_use_recovery) to { recovery = true })
            }
        }
        is EmailStep.NewPassword -> {
            var password by remember { mutableStateOf("") }
            val submit = { if (!busy && password.isNotEmpty()) onPassword(password) }
            CaptureBlock()
            StepFrame(stringResource(R.string.email_new_password_title), error, busy, stringResource(R.string.invite_confirm), !busy && password.isNotEmpty(), { submit() }, onBack) {
                SecretField(password, { password = it }, stringResource(R.string.email_password), ContentType.NewPassword, help = stringResource(R.string.email_password_help), onDone = { submit() })
            }
        }
        EmailStep.ResetAddress -> {
            var email by rememberSaveable { mutableStateOf("") }
            val submit = { if (!busy && email.isNotBlank()) onAddress(email) }
            StepFrame(stringResource(R.string.email_reset_title), error, busy, stringResource(R.string.email_send_code), !busy && email.isNotBlank(), { submit() }, onBack) {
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
            val secondary = if (recovery) null else stringResource(R.string.email_use_recovery) to { recovery = true }
            StepFrame(stringResource(R.string.email_reset_title), error, busy, stringResource(R.string.invite_confirm), ready, { submit() }, onBack, secondary) {
                if (!step.mail) {
                    ErrorBox(stringResource(R.string.email_mail_failed))
                } else if (!recovery) {
                    // 가입하지 않은 주소도 같은 답이라 「보냈어요」라고 단정하지 않는다.
                    Text(stringResource(R.string.email_reset_sent, step.email), style = MaterialTheme.typography.bodyMedium)
                    PickleButton(stringResource(R.string.email_resend), onResend, Modifier, ButtonKind.Text, !busy)
                }
                PickleField(
                    value = code,
                    onValueChange = { code = it },
                    label = stringResource(if (recovery) R.string.email_recovery_code else R.string.email_code),
                    keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = if (recovery) KeyboardType.Password else KeyboardType.Number, imeAction = ImeAction.Next),
                )
                SecretField(password, { password = it }, stringResource(R.string.email_new_password), ContentType.NewPassword, help = stringResource(R.string.email_password_help), onDone = { submit() })
            }
        }
        is EmailStep.Recovery -> {
            CaptureBlock()
            IntroScreen(dock = { PickleButton(stringResource(R.string.email_saved), onSaved, Modifier.fillMaxWidth(), enabled = !busy) }) {
                Text(stringResource(R.string.email_codes_title), style = MaterialTheme.typography.headlineMedium)
                Text(stringResource(R.string.email_codes_warning), style = MaterialTheme.typography.bodyMedium)
                SelectionContainer {
                    Text(step.codes.joinToString("\n"), style = MaterialTheme.typography.titleMedium.copy(fontFamily = FontFamily.Monospace))
                }
                if (busy) Progress()
            }
        }
    }
}

@Composable
private fun CodeStep(email: String, error: String?, busy: Boolean, onCode: (String) -> Unit, onBack: () -> Unit, secondary: Pair<String, () -> Unit>) {
    var code by rememberSaveable { mutableStateOf("") }
    val submit = { if (!busy && code.isNotBlank()) onCode(code) }
    StepFrame(stringResource(R.string.email_code_title), error, busy, stringResource(R.string.invite_confirm), !busy && code.isNotBlank(), { submit() }, onBack, secondary) {
        Text(stringResource(R.string.email_code_sent, email), style = MaterialTheme.typography.bodyMedium)
        PickleField(
            value = code,
            onValueChange = { code = it },
            label = stringResource(R.string.email_code),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { submit() }),
        )
    }
}

@Composable
private fun StepFrame(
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
            PickleButton(stringResource(R.string.email_back), onBack, Modifier.fillMaxWidth(), ButtonKind.Text, !busy)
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
        label = stringResource(R.string.email_address),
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
    PickleButton(stringResource(if (shown) R.string.email_hide_password else R.string.email_show_password), { shown = !shown }, Modifier, ButtonKind.Text)
}

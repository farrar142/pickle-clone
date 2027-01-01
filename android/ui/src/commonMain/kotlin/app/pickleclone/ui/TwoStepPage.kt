package app.pickleclone.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.input.KeyboardType
import androidx.lifecycle.compose.LifecycleResumeEffect
import app.pickleclone.Passkeys
import app.pickleclone.TwoStep
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.RecoveryCodes
import app.pickleclone.designsystem.SwitchRow
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.device_phone
import app.pickleclone.ui.resources.account_sign_in_again
import app.pickleclone.ui.resources.email_saved
import app.pickleclone.ui.resources.error_network
import app.pickleclone.ui.resources.invite_confirm
import app.pickleclone.ui.resources.login_request_allow
import app.pickleclone.ui.resources.login_request_deny
import app.pickleclone.ui.resources.login_request_device
import app.pickleclone.ui.resources.login_request_title
import app.pickleclone.ui.resources.passkey_add
import app.pickleclone.ui.resources.passkey_delete
import app.pickleclone.ui.resources.passkey_title
import app.pickleclone.ui.resources.two_step_app
import app.pickleclone.ui.resources.two_step_code
import app.pickleclone.ui.resources.two_step_codes_lost
import app.pickleclone.ui.resources.two_step_codes_warning
import app.pickleclone.ui.resources.two_step_default
import app.pickleclone.ui.resources.two_step_new_codes
import app.pickleclone.ui.resources.two_step_open_app
import app.pickleclone.ui.resources.two_step_secret
import app.pickleclone.ui.resources.two_step_sms
import app.pickleclone.ui.resources.two_step_title
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/** 2단계 인증 설정과 「다시 로그인」(로그아웃). */
data class TwoStepUi(val twoStep: TwoStep, val signInAgain: () -> Unit)

val LocalTwoStep = staticCompositionLocalOf<TwoStepUi?> { null }

/** 「보안」 안의 2단계 인증과 패스키(명세 21 §16.25). 서버가 모르면 아무것도 두지 않는다. */
@Composable
internal fun TwoStepSection(ui: TwoStepUi) {
    val two = ui.twoStep
    val state by two.state.collectAsState()
    val scope = rememberCoroutineScope()
    LaunchedEffect(two) { two.refresh() }
    DisposableEffect(two) { onDispose { two.close() } }
    val status = state.status ?: return
    val passkeys = LocalPasskeys.current
    val uris = LocalUriHandler.current
    val busy = state.busy
    Column(Modifier.fillMaxWidth()) {
        Heading(stringResource(Res.string.two_step_title))
        val codes = state.codes
        val setup = state.setup
        if (codes != null) {
            CaptureBlock()
            Body {
                Text(stringResource(Res.string.two_step_codes_warning), style = MaterialTheme.typography.bodyMedium)
                RecoveryCodes(codes)
                PickleButton(stringResource(Res.string.email_saved), two::close, Modifier.fillMaxWidth())
            }
        } else if (setup != null) {
            CaptureBlock()
            Body {
                var code by remember { mutableStateOf("") }
                PickleButton(stringResource(Res.string.two_step_open_app), { runCatching { uris.openUri(setup.uri) } }, Modifier.fillMaxWidth(), ButtonKind.Outline)
                Text(stringResource(Res.string.two_step_secret), style = MaterialTheme.typography.labelMedium)
                SelectionContainer { Text(setup.secret, style = MaterialTheme.typography.bodyLarge) }
                PickleField(
                    value = code,
                    onValueChange = { code = it },
                    label = stringResource(Res.string.two_step_code),
                    keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Number),
                )
                PickleButton(stringResource(Res.string.invite_confirm), { scope.launch { two.confirmTotp(code) } }, Modifier.fillMaxWidth(), enabled = !busy && code.isNotBlank())
            }
        } else {
            SwitchRow(stringResource(Res.string.two_step_app), checked = status.totp, onCheckedChange = { on -> scope.launch { if (on) two.startTotp() else two.turnOff("totp") } })
            if (status.sms || status.smsAvailable) {
                SwitchRow(stringResource(Res.string.two_step_sms), checked = status.sms, onCheckedChange = { on -> scope.launch { if (on) two.smsOn() else two.turnOff("sms") } })
            }
            if (status.totp && status.sms) {
                Heading(stringResource(Res.string.two_step_default))
                listOf("totp" to Res.string.two_step_app, "sms" to Res.string.two_step_sms).forEach { (method, label) ->
                    ListRow(stringResource(label), onClick = { scope.launch { two.chooseDefault(method) } }, trailing = { if (status.defaultMethod == method) Text("✓") })
                }
            }
            if (status.totp || status.sms) {
                ListRow(stringResource(Res.string.two_step_new_codes), onClick = { scope.launch { two.newCodes() } })
            }
        }
        val registered = status.passkeys
        if (registered != null) {
            Heading(stringResource(Res.string.passkey_title))
            var removing by remember { mutableStateOf<String?>(null) }
            registered.forEach { passkey ->
                ListRow(passkey.name, trailing = { PickleButton(stringResource(Res.string.passkey_delete), { removing = passkey.id }, Modifier, ButtonKind.Text, !busy) })
            }
            if (passkeys != null) {
                val name = deviceName()
                ListRow(stringResource(Res.string.passkey_add), onClick = { scope.launch { two.addPasskey(passkeys, name) } })
            }
            removing?.let { id ->
                PickleConfirmDialog(
                    stringResource(Res.string.passkey_delete),
                    confirm = stringResource(Res.string.passkey_delete),
                    onConfirm = { removing = null; scope.launch { two.removePasskey(id) } },
                    onDismiss = { removing = null },
                    danger = true,
                )
            }
        }
        Body {
            if (state.codesLost) Text(stringResource(Res.string.two_step_codes_lost), style = MaterialTheme.typography.bodyMedium)
            state.error?.let { ErrorBox(it.message?.ifEmpty { null } ?: stringResource(Res.string.error_network)) }
            if (state.reauth) PickleButton(stringResource(Res.string.account_sign_in_again), ui.signInAgain, Modifier.fillMaxWidth(), ButtonKind.Outline)
            if (busy) Progress()
        }
    }
}

@Composable
private fun Heading(text: String) = Text(
    text,
    Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
    style = MaterialTheme.typography.titleMedium,
)

@Composable
private fun Body(content: @Composable () -> Unit) = Column(
    Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
    verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
) { content() }

/** 새 기기의 로그인 요청. 앱이 앞에 올 때마다 읽는다. */
@Composable
internal fun LoginRequestPrompt(two: TwoStep) {
    val state by two.state.collectAsState()
    val scope = rememberCoroutineScope()
    LifecycleResumeEffect(two) {
        scope.launch { two.refreshRequests() }
        onPauseOrDispose {}
    }
    val request = state.requests.firstOrNull() ?: return
    PickleConfirmDialog(
        stringResource(Res.string.login_request_title),
        confirm = stringResource(Res.string.login_request_allow),
        onConfirm = { scope.launch { two.answer(request.id, true) } },
        // 밖을 눌러 닫아도 거절하지 않는다.
        onDismiss = two::dismissRequests,
        message = stringResource(Res.string.login_request_device, request.device ?: stringResource(Res.string.device_phone), createdLabel(request.requestedAt).orEmpty()),
    ) {
        state.requestError?.let { ErrorBox(it.message?.ifEmpty { null } ?: stringResource(Res.string.error_network)) }
        PickleButton(stringResource(Res.string.login_request_deny), { scope.launch { two.answer(request.id, false) } }, Modifier.fillMaxWidth(), ButtonKind.Outline)
    }
}

/** 이 휴대폰의 패스키 창. null 이면 패스키 줄과 버튼이 없다. */
val LocalPasskeys = staticCompositionLocalOf<Passkeys?> { null }

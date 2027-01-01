package app.pickleclone.ui

import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import app.pickleclone.MfaStep
import app.pickleclone.Screen
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleField
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.email_resend
import app.pickleclone.ui.resources.invite_confirm
import app.pickleclone.ui.resources.mfa_approval_denied
import app.pickleclone.ui.resources.mfa_approval_title
import app.pickleclone.ui.resources.mfa_approval_wait
import app.pickleclone.ui.resources.mfa_backup_code
import app.pickleclone.ui.resources.mfa_backup_title
import app.pickleclone.ui.resources.mfa_sms_sent
import app.pickleclone.ui.resources.mfa_title
import app.pickleclone.ui.resources.mfa_totp_help
import app.pickleclone.ui.resources.mfa_use_approval
import app.pickleclone.ui.resources.mfa_use_backup
import app.pickleclone.ui.resources.mfa_use_sms
import app.pickleclone.ui.resources.mfa_use_totp
import app.pickleclone.ui.resources.two_step_code
import kotlinx.coroutines.delay
import org.jetbrains.compose.resources.stringResource

private const val APPROVAL_POLL_MILLIS = 3_000L

/** 로그인의 2단계(명세 21 §16.25). 고를 수 있는 다른 길은 아래에 둔다. */
@Composable
internal fun MfaScreen(screen: Screen.Mfa, error: String?, actions: SignInActions) {
    BackHandler(onBack = actions.mfaCancel)
    CaptureBlock()
    val step = screen.step
    val busy = screen.busy
    val methods = screen.challenge.methods
    val others: @Composable () -> Unit = {
        if (step != MfaStep.Totp && "totp" in methods) Other(stringResource(Res.string.mfa_use_totp), busy) { actions.mfaChoose(MfaStep.Totp) }
        if (step != MfaStep.Sms && "sms" in methods) Other(stringResource(Res.string.mfa_use_sms), busy) { actions.mfaChoose(MfaStep.Sms) }
        if (step != MfaStep.Backup) Other(stringResource(Res.string.mfa_use_backup), busy) { actions.mfaChoose(MfaStep.Backup) }
        if (step != MfaStep.Approval) Other(stringResource(Res.string.mfa_use_approval), busy) { actions.mfaChoose(MfaStep.Approval) }
    }
    if (step == MfaStep.Approval) {
        val poll by rememberUpdatedState(actions.mfaPoll)
        LaunchedEffect(screen.challenge.token, screen.denied) {
            while (!screen.denied) {
                delay(APPROVAL_POLL_MILLIS)
                poll()
            }
        }
        StepFrame(stringResource(Res.string.mfa_approval_title), error, busy, stringResource(Res.string.invite_confirm), false, {}, actions.mfaCancel) {
            Text(stringResource(if (screen.denied) Res.string.mfa_approval_denied else Res.string.mfa_approval_wait), style = MaterialTheme.typography.bodyMedium)
            // 거절하면 그 로그인은 끝난다. 남는 길은 처음부터다.
            if (!screen.denied) others()
        }
        return
    }
    key(step) {
        var code by remember { mutableStateOf("") }
        val ready = !busy && code.isNotBlank()
        val submit = { if (ready) actions.mfaSubmit(code) }
        val backup = step == MfaStep.Backup
        StepFrame(
            stringResource(if (backup) Res.string.mfa_backup_title else Res.string.mfa_title),
            error,
            busy,
            stringResource(Res.string.invite_confirm),
            ready,
            { submit() },
            actions.mfaCancel,
            if (step == MfaStep.Sms) stringResource(Res.string.email_resend) to actions.mfaResend else null,
        ) {
            if (step == MfaStep.Totp) Text(stringResource(Res.string.mfa_totp_help), style = MaterialTheme.typography.bodyMedium)
            if (step == MfaStep.Sms) Text(stringResource(Res.string.mfa_sms_sent), style = MaterialTheme.typography.bodyMedium)
            PickleField(
                value = code,
                onValueChange = { code = it },
                label = stringResource(if (backup) Res.string.mfa_backup_code else Res.string.two_step_code),
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = if (backup) KeyboardType.Password else KeyboardType.Number, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { submit() }),
            )
            others()
        }
    }
}

@Composable
private fun Other(label: String, busy: Boolean, onClick: () -> Unit) = PickleButton(label, onClick, Modifier, ButtonKind.Text, !busy)

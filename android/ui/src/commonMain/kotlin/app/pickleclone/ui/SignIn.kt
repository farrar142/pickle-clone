package app.pickleclone.ui

import app.pickleclone.Passkeys
import app.pickleclone.MfaStep
import app.pickleclone.ui.resources.deletion_done
import app.pickleclone.designsystem.PickleConfirmDialog
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.getValue
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import app.pickleclone.EmailError
import app.pickleclone.EmailStep
import app.pickleclone.LoginWays
import app.pickleclone.Screen
import app.pickleclone.SignInView
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.signInView
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.error_login_failed
import app.pickleclone.ui.resources.error_network
import app.pickleclone.ui.resources.login_ways_failed
import org.jetbrains.compose.resources.stringResource

/** 로그인 전의 화면이 부르는 동작. 컨트롤러는 루트가 잇는다. */
class SignInActions(
    /** 화면에 들어올 때. 화면이 사라지면 함께 취소된다. */
    val loadLoginWays: suspend () -> Unit,
    val retryLoginWays: () -> Unit,
    /** 재설정 화면이면 재설정 번호를, 아니면 가입 번호를 보낸다. null 은 같은 주소로 다시 보낸다. */
    val sendCode: (reset: Boolean, email: String?) -> Unit,
    val submitCode: (code: String, recovery: Boolean) -> Unit,
    val choosePassword: (String) -> Unit,
    val resetPassword: (code: String, password: String, recovery: Boolean) -> Unit,
    val recoverySaved: () -> Unit,
    val leaveEmail: () -> Unit,
    val submitInvite: (String) -> Unit,
    val haveAccount: () -> Unit,
    val passwordLogin: (email: String, password: String) -> Unit,
    val startReset: () -> Unit,
    val startSignup: () -> Unit,
    val chooseProvider: (String) -> Unit,
    val backToInvite: () -> Unit,
    val passkeyLogin: (Passkeys) -> Unit,
    val mfaChoose: (MfaStep) -> Unit,
    val mfaSubmit: (String) -> Unit,
    val mfaResend: () -> Unit,
    /** 승인을 한 번 확인한다. */
    val mfaPoll: suspend () -> Unit,
    val mfaCancel: () -> Unit,
    val startPhone: () -> Unit = {},
    val sendPhoneCode: (number: String, country: String) -> Unit = { _, _ -> },
    val submitPhoneCode: (String) -> Unit = {},
    val leavePhone: () -> Unit = {},
    val startWaitlist: () -> Unit = {},
    val leaveWaitlist: () -> Unit = {},
    val regionSupported: (List<String>) -> Boolean = { true },
)

/** 로그인 전의 화면. 서버가 켠 방식에 따라 고른다. */
@Composable
fun SignIn(screen: Screen, ways: LoginWays, actions: SignInActions, waitlisted: Boolean = false) {
    LaunchedEffect(Unit) { actions.loadLoginWays() }

    val known = ways as? LoginWays.Known
    if (screen is Screen.Email) {
        EmailStepScreen(
            step = screen.step,
            error = screen.error?.let { emailErrorText(it) },
            busy = screen.busy,
            onAddress = { email -> actions.sendCode(screen.step == EmailStep.ResetAddress, email) },
            onCode = { code -> actions.submitCode(code, false) },
            onRecoveryCode = { code -> actions.submitCode(code, true) },
            onResend = { actions.sendCode(screen.step is EmailStep.Reset, null) },
            onPassword = actions.choosePassword,
            onReset = actions.resetPassword,
            onSaved = actions.recoverySaved,
            onBack = actions.leaveEmail,
        )
        return
    }
    if (screen is Screen.Phone) {
        PhoneLoginScreen(screen, known?.phone.orEmpty(), screen.error?.let { emailErrorText(it) }, actions)
        return
    }
    if (screen is Screen.Mfa) {
        MfaScreen(screen, screen.error?.let { emailErrorText(it) }, actions)
        return
    }
    val passkeys = LocalPasskeys.current
    val onPasskey: (() -> Unit)? = passkeys?.takeIf { known?.passkey == true }?.let { { actions.passkeyLogin(it) } }
    val invite = screen as? Screen.Invite
    val login = screen as? Screen.Login
    val error = invite?.error ?: login?.error
    val busy = invite?.busy == true || login?.busy == true

    var told by rememberSaveable { mutableStateOf(false) }
    if (invite?.deleted == true && !told) {
        PickleConfirmDialog(stringResource(Res.string.deletion_done), confirm = null, onConfirm = {}, onDismiss = { told = true })
    }

    val onPhone = actions.startPhone.takeIf { known?.phone?.isNotEmpty() == true }

    when (signInView(ways, invite != null)) {
        SignInView.Failed -> Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                LoadFailed(stringResource(Res.string.login_ways_failed), actions.retryLoginWays)
            }
        }
        SignInView.Invite -> InviteScreen(
            error = error,
            busy = busy,
            onSubmit = actions.submitInvite,
            onHaveAccount = actions.haveAccount,
            linkCode = invite?.code,
            waitlist = if (known?.waitlist == true && known.phone.isNotEmpty()) WaitlistUi(waitlisted, actions.startWaitlist, actions.leaveWaitlist, known.waitlistDays) else null,
            regionSupported = actions.regionSupported(known?.signupCountries.orEmpty()),
        )
        SignInView.Login -> if (known?.password == true) EmailLoginScreen(
            error = login?.emailError?.let { emailErrorText(it) } ?: error?.let { errorText(it) },
            busy = busy,
            buttons = known.buttons,
            onLogin = actions.passwordLogin,
            onForgot = actions.startReset,
            onSignup = if (known.signup && (!known.inviteRequired || login?.inviteToken != null)) actions.startSignup else null,
            onProvider = actions.chooseProvider,
            onBack = actions.backToInvite,
            onPasskey = onPasskey,
            onPhone = onPhone,
        ) else LoginScreen(
            error = error,
            busy = busy,
            onProvider = actions.chooseProvider,
            onBack = actions.backToInvite,
            buttons = known?.buttons,
            onPasskey = onPasskey,
            onPhone = onPhone,
            message = login?.emailError?.let { emailErrorText(it) },
        )
    }
}

@Composable
private fun emailErrorText(error: EmailError): String =
    error.message?.ifEmpty { null } ?: stringResource(if (error.message == null) Res.string.error_network else Res.string.error_login_failed)

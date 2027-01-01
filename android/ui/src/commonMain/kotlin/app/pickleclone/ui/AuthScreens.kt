package app.pickleclone.ui

import app.pickleclone.ui.resources.passkey_login
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.ImeAction
import app.pickleclone.UiError
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleDisc
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.LoginButton
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.error_access_denied
import app.pickleclone.ui.resources.error_birth_invalid
import app.pickleclone.ui.resources.error_offensive
import app.pickleclone.ui.resources.error_invalid_pickle_name
import app.pickleclone.ui.resources.error_invalid_profile
import app.pickleclone.ui.resources.error_invite_closed
import app.pickleclone.ui.resources.error_invite_invalid
import app.pickleclone.ui.resources.error_invite_required
import app.pickleclone.ui.resources.error_invite_used
import app.pickleclone.ui.resources.error_login_expired
import app.pickleclone.ui.resources.error_login_failed
import app.pickleclone.ui.resources.error_network
import app.pickleclone.ui.resources.error_rate_limited
import app.pickleclone.ui.resources.error_save_failed
import app.pickleclone.ui.resources.invite_confirm
import app.pickleclone.ui.resources.invite_have_account
import app.pickleclone.ui.resources.invite_hint
import app.pickleclone.ui.resources.invite_title
import app.pickleclone.ui.resources.login_back
import app.pickleclone.ui.resources.login_google
import app.pickleclone.ui.resources.login_kakao
import app.pickleclone.ui.resources.login_phone
import app.pickleclone.ui.resources.login_line
import app.pickleclone.ui.resources.login_kakao_account
import app.pickleclone.ui.resources.login_apple
import app.pickleclone.ui.resources.login_title
import org.jetbrains.compose.resources.stringResource

@Composable
internal fun errorText(error: UiError): String = stringResource(
    when (error) {
        UiError.InviteInvalid -> Res.string.error_invite_invalid
        UiError.InviteUsed -> Res.string.error_invite_used
        UiError.InviteClosed -> Res.string.error_invite_closed
        UiError.RateLimited -> Res.string.error_rate_limited
        UiError.Network -> Res.string.error_network
        UiError.InviteRequired -> Res.string.error_invite_required
        UiError.AccessDenied -> Res.string.error_access_denied
        UiError.LoginExpired -> Res.string.error_login_expired
        UiError.LoginFailed -> Res.string.error_login_failed
        UiError.InvalidProfile -> Res.string.error_invalid_profile
        UiError.InvalidPickleName -> Res.string.error_invalid_pickle_name
        UiError.Offensive -> Res.string.error_offensive
        // 나이는 [ProfileScreen] 이 세는 수를 넣어 따로 보인다.
        UiError.Underage -> Res.string.error_birth_invalid
        UiError.SaveFailed -> Res.string.error_save_failed
    },
)

/** 화면 단위 오류 상자. 입력 칸의 오류는 칸 아래([PickleField])에. */
@Composable
internal fun ErrorBoxLine(error: UiError?) {
    if (error != null) ErrorBox(errorText(error))
}

/** 초대 코드가 틀린 오류는 칸 아래에, 나머지는 상자로. */
private fun UiError.isAboutCode() = this == UiError.InviteInvalid || this == UiError.InviteUsed || this == UiError.InviteClosed || this == UiError.InviteRequired

@Composable
fun InviteScreen(error: UiError?, busy: Boolean, onSubmit: (String) -> Unit, onHaveAccount: () -> Unit, linkCode: String? = null) {
    var code by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(linkCode) { if (linkCode != null) code = linkCode }
    // 오류는 코드를 고치면 지운다(서버가 새 오류를 주면 다시 보인다).
    var shownError by remember(error) { mutableStateOf(error) }
    val submit = { if (!busy && code.isNotBlank()) onSubmit(code) }
    val codeError = shownError?.takeIf { it.isAboutCode() }
    IntroScreen(
        dock = {
            PickleButton(stringResource(Res.string.invite_confirm), { submit() }, Modifier.fillMaxWidth(), enabled = !busy && code.isNotBlank())
            PickleButton(stringResource(Res.string.invite_have_account), onHaveAccount, Modifier.fillMaxWidth(), ButtonKind.Text)
        },
    ) {
        PickleDisc(PickleTheme.sizes.pickleIntro)
        Text(stringResource(Res.string.invite_title), style = MaterialTheme.typography.headlineMedium)
        PickleField(
            value = code,
            onValueChange = {
                code = it
                shownError = null
            },
            label = stringResource(Res.string.invite_hint),
            error = codeError?.let { errorText(it) },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { submit() }),
        )
        ErrorBoxLine(shownError?.takeIf { !it.isAboutCode() })
        if (busy) Progress()
    }
}

/** 서버가 준 이름은 한 언어뿐이라 아는 제공자는 화면 언어의 이름을 쓴다. */
@Composable
internal fun providerLabel(button: LoginButton): String = when (button.id) {
    "google" -> stringResource(Res.string.login_google)
    "kakao" -> stringResource(Res.string.login_kakao)
    "kakao_account" -> stringResource(Res.string.login_kakao_account)
    "apple" -> stringResource(Res.string.login_apple)
    "line" -> stringResource(Res.string.login_line)
    else -> button.label
}

@Composable
fun LoginScreen(error: UiError?, busy: Boolean, onProvider: (String) -> Unit, onBack: () -> Unit, buttons: List<LoginButton>? = null, onPasskey: (() -> Unit)? = null, onPhone: (() -> Unit)? = null, message: String? = null) {
    // 시스템 뒤로 가기도 화면의 「초대 코드 다시 입력」와 같다.
    BackHandler(onBack = onBack)
    IntroScreen(
        dock = {
            // 서버의 답이 없으면(옛 서버·읽는 중) 지금의 두 버튼.
            val shown = buttons ?: listOf(LoginButton("google", ""), LoginButton("kakao", ""))
            if (onPasskey != null) PickleButton(stringResource(Res.string.passkey_login), onPasskey, Modifier.fillMaxWidth(), ButtonKind.Outline, !busy)
            shown.forEach { b -> PickleButton(providerLabel(b), { onProvider(b.id) }, Modifier.fillMaxWidth(), ButtonKind.Outline, !busy) }
            if (onPhone != null) PickleButton(stringResource(Res.string.login_phone), onPhone, Modifier.fillMaxWidth(), ButtonKind.Outline, !busy)
            PickleButton(stringResource(Res.string.login_back), onBack, Modifier.fillMaxWidth(), ButtonKind.Text)
        },
    ) {
        PickleDisc(PickleTheme.sizes.pickleIntro)
        Text(stringResource(Res.string.login_title), style = MaterialTheme.typography.headlineMedium)
        if (message != null) ErrorBox(message) else ErrorBoxLine(error)
        if (busy) Progress()
    }
}

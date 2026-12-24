package kr.co.sandcorp.pickle.ui

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.activity.compose.BackHandler
import androidx.compose.material3.MaterialTheme
import kr.co.sandcorp.pickle.designsystem.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.R
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import kr.co.sandcorp.pickle.designsystem.ButtonKind
import kr.co.sandcorp.pickle.designsystem.ErrorBox
import kr.co.sandcorp.pickle.designsystem.PickleButton
import kr.co.sandcorp.pickle.designsystem.PickleDisc
import kr.co.sandcorp.pickle.designsystem.PickleField
import kr.co.sandcorp.pickle.designsystem.Progress
import kr.co.sandcorp.pickle.UiError
import kr.co.sandcorp.pickle.protocol.Provider

@Composable
internal fun errorText(error: UiError): String = stringResource(
    when (error) {
        UiError.InviteInvalid -> R.string.error_invite_invalid
        UiError.InviteUsed -> R.string.error_invite_used
        UiError.InviteClosed -> R.string.error_invite_closed
        UiError.CodeInvalid -> R.string.error_code_invalid
        UiError.RateLimited -> R.string.error_rate_limited
        UiError.Network -> R.string.error_network
        UiError.InviteRequired -> R.string.error_invite_required
        UiError.AccessDenied -> R.string.error_access_denied
        UiError.LoginExpired -> R.string.error_login_expired
        UiError.LoginFailed -> R.string.error_login_failed
        UiError.InvalidProfile -> R.string.error_invalid_profile
        UiError.InvalidPickleName -> R.string.error_invalid_pickle_name
        UiError.SaveFailed -> R.string.error_save_failed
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
            PickleButton(stringResource(R.string.invite_confirm), { submit() }, Modifier.fillMaxWidth(), enabled = !busy && code.isNotBlank())
            PickleButton(stringResource(R.string.invite_have_account), onHaveAccount, Modifier.fillMaxWidth(), ButtonKind.Text)
        },
    ) {
        PickleDisc(PickleTheme.sizes.pickleIntro)
        Text(stringResource(R.string.invite_title), style = MaterialTheme.typography.headlineMedium)
        PickleField(
            value = code,
            onValueChange = {
                code = it
                shownError = null
            },
            label = stringResource(R.string.invite_hint),
            error = codeError?.let { errorText(it) },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { submit() }),
        )
        ErrorBoxLine(shownError?.takeIf { !it.isAboutCode() })
        if (busy) Progress()
    }
}

@Composable
fun LoginScreen(error: UiError?, busy: Boolean, onProvider: (Provider) -> Unit, onBack: () -> Unit) {
    // 시스템 뒤로 가기도 화면의 「초대 코드 다시 입력」와 같다.
    BackHandler(onBack = onBack)
    IntroScreen(
        dock = {
            PickleButton(stringResource(R.string.login_google), { onProvider(Provider.GOOGLE) }, Modifier.fillMaxWidth(), ButtonKind.Outline, !busy)
            PickleButton(stringResource(R.string.login_kakao), { onProvider(Provider.KAKAO) }, Modifier.fillMaxWidth(), ButtonKind.Outline, !busy)
            PickleButton(stringResource(R.string.login_back), onBack, Modifier.fillMaxWidth(), ButtonKind.Text)
        },
    ) {
        PickleDisc(PickleTheme.sizes.pickleIntro)
        Text(stringResource(R.string.login_title), style = MaterialTheme.typography.headlineMedium)
        ErrorBoxLine(error)
        if (busy) Progress()
    }
}

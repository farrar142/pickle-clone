package kr.co.sandcorp.pickle.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.activity.compose.BackHandler
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import kr.co.sandcorp.pickle.designsystem.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.UiError
import kr.co.sandcorp.pickle.protocol.Provider

@Composable
internal fun errorText(error: UiError): String = stringResource(
    when (error) {
        UiError.InviteInvalid -> R.string.error_invite_invalid
        UiError.InviteUsed -> R.string.error_invite_used
        UiError.InviteClosed -> R.string.error_invite_closed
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

@Composable
internal fun ErrorLine(error: UiError?) {
    if (error != null) {
        Text(errorText(error), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
    }
}

@Composable
fun InviteScreen(error: UiError?, busy: Boolean, onSubmit: (String) -> Unit, onHaveAccount: () -> Unit, linkCode: String? = null) {
    var code by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(linkCode) { if (linkCode != null) code = linkCode }
    // 오류는 코드를 고치면 지운다(서버가 새 오류를 주면 다시 보인다).
    var shownError by remember(error) { mutableStateOf(error) }
    val submit = { if (!busy && code.isNotBlank()) onSubmit(code) }
    Column(
        Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(PickleTheme.spacing.screenHorizontal),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.lg, Alignment.CenterVertically),
    ) {
        Text(stringResource(R.string.invite_title), style = MaterialTheme.typography.displaySmall)
        OutlinedTextField(
            value = code,
            onValueChange = {
                code = it
                shownError = null
            },
            label = { Text(stringResource(R.string.invite_hint)) },
            singleLine = true,
            isError = shownError != null,
            keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = androidx.compose.foundation.text.KeyboardActions(onDone = { submit() }),
            modifier = Modifier.fillMaxWidth(),
        )
        ErrorLine(shownError)
        Button(onClick = submit, enabled = !busy && code.isNotBlank(), modifier = Modifier.fillMaxWidth()) {
            if (busy) CircularProgressIndicator() else Text(stringResource(R.string.invite_confirm))
        }
        TextButton(onClick = onHaveAccount, modifier = Modifier.fillMaxWidth()) {
            Text(stringResource(R.string.invite_have_account))
        }
    }
}

@Composable
fun LoginScreen(error: UiError?, busy: Boolean, onProvider: (Provider) -> Unit, onBack: () -> Unit) {
    // 시스템 뒤로 가기도 화면의 「초대 코드 다시 입력」와 같다.
    BackHandler(onBack = onBack)
    Column(
        Modifier.fillMaxSize().padding(PickleTheme.spacing.screenHorizontal),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.lg, Alignment.CenterVertically),
    ) {
        Text(stringResource(R.string.login_title), style = MaterialTheme.typography.displaySmall)
        ErrorLine(error)
        Button(onClick = { onProvider(Provider.GOOGLE) }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
            Text(stringResource(R.string.login_google))
        }
        Button(onClick = { onProvider(Provider.KAKAO) }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
            Text(stringResource(R.string.login_kakao))
        }
        if (busy) CircularProgressIndicator()
        TextButton(onClick = onBack, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.login_back)) }
    }
}

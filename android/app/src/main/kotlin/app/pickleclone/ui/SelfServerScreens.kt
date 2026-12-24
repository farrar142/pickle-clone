package app.pickleclone.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import kotlinx.coroutines.launch
import app.pickleclone.R
import app.pickleclone.SelfServer
import app.pickleclone.UiError
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleDisc
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.Text
import okhttp3.HttpUrl

/** 서버 주소를 넣고, 그 서버가 내는 인증서 지문이 `logs setup` 의 것과 같은지 확인한다. 확인 전에는 아무것도 보내지 않는다. */
@Composable
fun SelfServerScreen(probe: suspend (HttpUrl) -> String?, onConfirm: (HttpUrl, String) -> Unit) {
    var address by rememberSaveable { mutableStateOf("") }
    var found by remember { mutableStateOf<Pair<HttpUrl, String>?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<Int?>(null) }
    val scope = rememberCoroutineScope()
    val connect = {
        val url = SelfServer.parse(address)
        if (url == null) {
            error = R.string.self_address_invalid
        } else if (!busy) {
            busy = true
            error = null
            scope.launch {
                val pin = probe(url)
                busy = false
                if (pin == null) error = R.string.self_unreachable else found = url to pin
            }
        }
    }
    val current = found
    IntroScreen(
        dock = {
            if (current == null) {
                PickleButton(stringResource(R.string.self_connect), { connect() }, Modifier.fillMaxWidth(), enabled = !busy && address.isNotBlank())
            } else {
                PickleButton(stringResource(R.string.self_print_match), { onConfirm(current.first, current.second) }, Modifier.fillMaxWidth())
                PickleButton(stringResource(R.string.self_print_retry), { found = null }, Modifier.fillMaxWidth(), ButtonKind.Text)
            }
        },
    ) {
        PickleDisc(PickleTheme.sizes.pickleIntro)
        if (current == null) {
            Text(stringResource(R.string.self_server_title), style = MaterialTheme.typography.headlineMedium)
            PickleField(
                value = address,
                onValueChange = {
                    address = it
                    error = null
                },
                label = stringResource(R.string.self_server_address),
                placeholder = "192.0.2.10",
                error = error?.let { stringResource(it) },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { connect() }),
            )
            if (busy) Progress()
        } else {
            Text(stringResource(R.string.self_print_title), style = MaterialTheme.typography.headlineMedium)
            Text(current.second.chunked(4).joinToString(" "), style = MaterialTheme.typography.headlineMedium)
            Text(stringResource(R.string.self_print_warning), style = MaterialTheme.typography.bodyMedium)
        }
    }
}

/** 접속 코드 하나로 로그인. `onBack` 은 다른 로그인 방식도 있는 서버에서 온 길을 돌아간다. */
@Composable
fun SelfCodeScreen(error: UiError?, busy: Boolean, onSubmit: (String) -> Unit, onChangeServer: (() -> Unit)?, onBack: (() -> Unit)? = null) {
    if (onBack != null) BackHandler(onBack = onBack)
    var code by rememberSaveable { mutableStateOf("") }
    var shownError by remember(error) { mutableStateOf(error) }
    val submit = { if (!busy && code.isNotBlank()) onSubmit(code) }
    IntroScreen(
        dock = {
            PickleButton(stringResource(R.string.self_code_confirm), { submit() }, Modifier.fillMaxWidth(), enabled = !busy && code.isNotBlank())
            if (onChangeServer != null) PickleButton(stringResource(R.string.self_change_server), onChangeServer, Modifier.fillMaxWidth(), ButtonKind.Text, !busy)
            if (onBack != null) PickleButton(stringResource(R.string.login_back), onBack, Modifier.fillMaxWidth(), ButtonKind.Text, !busy)
        },
    ) {
        PickleDisc(PickleTheme.sizes.pickleIntro)
        Text(stringResource(R.string.self_code_title), style = MaterialTheme.typography.headlineMedium)
        PickleField(
            value = code,
            onValueChange = {
                code = it
                shownError = null
            },
            label = stringResource(R.string.self_code_title),
            showLabel = false,
            placeholder = "XXXX-XXXX-XXXX-XXXX",
            error = shownError?.takeIf { it == UiError.CodeInvalid }?.let { errorText(it) },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { submit() }),
        )
        shownError?.takeIf { it != UiError.CodeInvalid }?.let { ErrorBox(errorText(it)) }
        if (busy) Progress()
    }
}

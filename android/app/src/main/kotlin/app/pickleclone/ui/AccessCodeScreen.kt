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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import app.pickleclone.R
import app.pickleclone.UiError
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleDisc
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.Text

/** 접속 코드 하나로 로그인. `onBack` 은 다른 로그인 방식도 있는 서버에서 온 길을 돌아간다. */
@Composable
fun AccessCodeScreen(error: UiError?, busy: Boolean, onSubmit: (String) -> Unit, onBack: (() -> Unit)? = null) {
    if (onBack != null) BackHandler(onBack = onBack)
    var code by rememberSaveable { mutableStateOf("") }
    var shownError by remember(error) { mutableStateOf(error) }
    val submit = { if (!busy && code.isNotBlank()) onSubmit(code) }
    IntroScreen(
        dock = {
            PickleButton(stringResource(R.string.access_code_confirm), { submit() }, Modifier.fillMaxWidth(), enabled = !busy && code.isNotBlank())
            if (onBack != null) PickleButton(stringResource(R.string.login_back), onBack, Modifier.fillMaxWidth(), ButtonKind.Text, !busy)
        },
    ) {
        PickleDisc(PickleTheme.sizes.pickleIntro)
        Text(stringResource(R.string.access_code_title), style = MaterialTheme.typography.headlineMedium)
        PickleField(
            value = code,
            onValueChange = {
                code = it
                shownError = null
            },
            label = stringResource(R.string.access_code_title),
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

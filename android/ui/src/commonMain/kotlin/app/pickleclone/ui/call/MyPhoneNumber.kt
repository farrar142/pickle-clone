package app.pickleclone.ui.call

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.saveMyPhoneNumber
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.phone_my_number
import app.pickleclone.ui.resources.phone_my_number_invalid
import app.pickleclone.ui.resources.phone_request_failed
import app.pickleclone.ui.resources.phone_save
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource

/** 010 번호를 적고 저장한다. 설정과 전화 확인 카드가 같이 쓴다. */
@Composable
internal fun MyNumberInput(server: ProactiveServer, modifier: Modifier = Modifier, initial: String = "", onCancel: (() -> Unit)? = null, onSaved: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    var number by remember(initial) { mutableStateOf(initial) }
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<StringResource?>(null) }
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        PickleField(
            number,
            { number = it.take(20); failure = null },
            stringResource(Res.string.phone_my_number),
            error = failure?.let { stringResource(it) },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
        )
        PickleButton(
            stringResource(Res.string.phone_save),
            {
                if (busy) return@PickleButton
                busy = true
                scope.launch {
                    when (val r = server.sessions.authorized { server.api.saveMyPhoneNumber(it, number) }) {
                        is ApiResult.Ok -> r.value.number?.let(onSaved)
                        is ApiResult.Failure -> failure = if (r.status == 400) Res.string.phone_my_number_invalid else Res.string.phone_request_failed
                        is ApiResult.NetworkError -> failure = Res.string.phone_request_failed
                    }
                    busy = false
                }
            },
            Modifier.fillMaxWidth(),
            ButtonKind.Outline,
            enabled = !busy && number.isNotBlank(),
        )
        onCancel?.let { PickleButton(stringResource(Res.string.cancel), it, Modifier.fillMaxWidth(), ButtonKind.Text) }
    }
}

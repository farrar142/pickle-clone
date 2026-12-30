package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.protocol.ApiResult
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.bubble_rewind
import app.pickleclone.ui.resources.rewind_failed
import app.pickleclone.ui.resources.rewind_message
import app.pickleclone.ui.resources.rewind_title
import app.pickleclone.ui.resources.rewind_unfinished
import app.pickleclone.ui.resources.rewind_unfinished_message
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/** 「이 말부터 지우기」 확인. 말풍선 메뉴와 화면 카드가 같은 창을 연다. 안 지워진 까닭도 여기서 보인다. */
@Composable
fun RewindDialog(messageId: String, rewind: suspend (String) -> ApiResult<Unit>, onClose: () -> Unit) {
    var sending by remember(messageId) { mutableStateOf(false) }
    var failure by remember(messageId) { mutableStateOf<ApiResult<Unit>?>(null) }
    val scope = rememberCoroutineScope()
    val failed = failure
    if (failed != null) {
        val unfinished = failed is ApiResult.Failure && failed.status == 409
        PickleConfirmDialog(
            title = stringResource(if (unfinished) Res.string.rewind_unfinished else Res.string.rewind_failed),
            message = if (unfinished) stringResource(Res.string.rewind_unfinished_message) else null,
            confirm = null,
            onConfirm = {},
            onDismiss = onClose,
        )
        return
    }
    PickleConfirmDialog(
        title = stringResource(Res.string.rewind_title),
        message = stringResource(Res.string.rewind_message),
        confirm = stringResource(Res.string.bubble_rewind),
        danger = true,
        confirmEnabled = !sending,
        onConfirm = {
            sending = true
            scope.launch {
                val result = rewind(messageId)
                // 404 는 이미 지워진 말이다.
                if (result is ApiResult.Ok || (result is ApiResult.Failure && result.status == 404)) onClose() else failure = result
                sending = false
            }
        },
        onDismiss = onClose,
    )
}

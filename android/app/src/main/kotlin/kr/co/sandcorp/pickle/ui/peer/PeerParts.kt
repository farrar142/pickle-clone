package kr.co.sandcorp.pickle.ui.peer

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.PeerTalk

/** 상대에게 전하는 글의 길이 한도(명세 05 §5). */
internal const val PEER_TEXT_MAX = 500

/** 실패한 까닭. `server` 는 서버가 준 글(있으면 그것을 보인다). */
internal data class Failure(val res: Int, val server: String? = null)

internal fun ApiResult<*>.failure(): Failure? = when (this) {
    is ApiResult.Ok -> null
    is ApiResult.NetworkError -> Failure(R.string.peer_send_failed)
    is ApiResult.Failure -> when (status) {
        404, 409 -> Failure(R.string.peer_changed)
        400 -> Failure(R.string.peer_send_failed, error?.message?.ifBlank { null })
        else -> Failure(R.string.peer_send_failed)
    }
}

internal class Loaded<T>(val value: T?, val failure: Int?, val reload: () -> Unit)

/** 화면을 열 때와 [PeerTalk.changes] 마다 다시 받는다. 다시 받다 실패하면 보이던 것을 둔다. */
@Composable
internal fun <T> rememberLoaded(talk: PeerTalk, key: String, load: suspend () -> ApiResult<T>): Loaded<T> {
    var version by remember(key) { mutableIntStateOf(0) }
    var value by remember(key) { mutableStateOf<T?>(null) }
    var failure by remember(key) { mutableStateOf<Int?>(null) }
    LaunchedEffect(talk, key) {
        talk.changes.collect { if (it == null || it == key || key == INBOX_KEY) version++ }
    }
    LaunchedEffect(talk, key, version) {
        when (val r = load()) {
            is ApiResult.Ok -> {
                value = r.value
                failure = null
            }
            is ApiResult.Failure -> if (r.status == 404) {
                value = null
                failure = R.string.peer_not_found
            } else if (value == null) failure = R.string.peer_load_failed
            is ApiResult.NetworkError -> if (value == null) failure = R.string.peer_load_failed
        }
    }
    return Loaded(value, failure) { version++ }
}

internal const val INBOX_KEY = "inbox"

@Composable
internal fun LoadingOrFailed(failure: Int?, onRetry: () -> Unit) {
    Box(Modifier.fillMaxSize(), Alignment.Center) {
        if (failure == null) {
            CircularProgressIndicator()
        } else {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(stringResource(failure), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (failure != R.string.peer_not_found) TextButton(onClick = onRetry) { Text(stringResource(R.string.connect_retry)) }
            }
        }
    }
}

@Composable
internal fun FailureDialog(failure: Int?, server: String?, onDismiss: () -> Unit) {
    if (failure == null) return
    AlertDialog(
        onDismissRequest = onDismiss,
        text = { Text(server ?: stringResource(failure)) },
        confirmButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.peer_ok)) } },
    )
}

/** 되돌릴 수 없는 동작의 확인. */
@Composable
internal fun ConfirmDialog(text: String, confirm: String, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        text = { Text(text) },
        confirmButton = { TextButton(onClick = onConfirm) { Text(confirm) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.peer_dismiss)) } },
    )
}

/** 「안 할래요」 뒤의 「다른 말 전하기」(선택). 비우면 글 없이 거절한다. */
@Composable
internal fun RejectDialog(onDismiss: () -> Unit, onReject: (text: String?) -> Unit) {
    var text by rememberSaveable { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        text = {
            Column(verticalArrangement = Arrangement.Center) {
                OutlinedTextField(
                    value = text,
                    onValueChange = { text = it.take(PEER_TEXT_MAX) },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text(stringResource(R.string.peer_reject_text)) },
                )
            }
        },
        confirmButton = { TextButton(onClick = { onReject(text.trim().ifEmpty { null }) }) { Text(stringResource(R.string.peer_reject)) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.peer_dismiss)) } },
    )
}

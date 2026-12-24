package kr.co.sandcorp.pickle.ui.peer

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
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
import kr.co.sandcorp.pickle.designsystem.LoadFailed
import kr.co.sandcorp.pickle.designsystem.PickleConfirmDialog
import kr.co.sandcorp.pickle.designsystem.PickleField
import kr.co.sandcorp.pickle.designsystem.Progress
import kr.co.sandcorp.pickle.designsystem.ScreenHeader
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
    if (failure == null) {
        Box(Modifier.fillMaxSize(), Alignment.Center) { Progress() }
    } else {
        LoadFailed(stringResource(failure), onRetry.takeIf { failure != R.string.peer_not_found })
    }
}

/** 뒤로+제목 머리와 본문. */
@Composable
internal fun PeerPage(title: String, onBack: () -> Unit, actions: @Composable RowScope.() -> Unit = {}, content: @Composable () -> Unit) {
    Column(Modifier.fillMaxSize()) {
        ScreenHeader(title, onBack = onBack, line = true, actions = actions)
        content()
    }
}

@Composable
internal fun FailureDialog(failure: Failure?, onDismiss: () -> Unit) {
    if (failure == null) return
    PickleConfirmDialog(
        title = stringResource(R.string.peer_failed_title),
        message = failure.server ?: stringResource(failure.res),
        confirm = null,
        onConfirm = {},
        onDismiss = onDismiss,
    )
}

/**
 * 거절의 확인. 약속은 「다른 말 전하기」(선택)가 있고 비우면 글 없이 거절한다.
 * 부탁([actionFor] 는 부탁한 사람)의 거절은 이야기를 끝내고 덧붙인 말이 전해지지 않아 칸이 없다.
 */
@Composable
internal fun RejectDialog(actionFor: String?, onDismiss: () -> Unit, onReject: (text: String?) -> Unit) {
    var text by rememberSaveable { mutableStateOf("") }
    PickleConfirmDialog(
        title = stringResource(if (actionFor == null) R.string.peer_reject_title else R.string.peer_reject_action_title),
        message = if (actionFor == null) stringResource(R.string.peer_reject_message) else stringResource(R.string.peer_reject_action_message, actionFor),
        confirm = stringResource(R.string.peer_reject_send),
        dismiss = stringResource(R.string.peer_back),
        danger = true,
        onDismiss = onDismiss,
        onConfirm = { onReject(text.trim().ifEmpty { null }) },
        content = if (actionFor == null) {
            { PickleField(text, { text = it.take(PEER_TEXT_MAX) }, stringResource(R.string.peer_reject_text), singleLine = false) }
        } else {
            null
        },
    )
}

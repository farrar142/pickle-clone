package app.pickleclone.ui.peer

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
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.ScreenHeader
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.PeerTalk
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.peer_back
import app.pickleclone.ui.resources.peer_changed
import app.pickleclone.ui.resources.peer_failed_title
import app.pickleclone.ui.resources.peer_load_failed
import app.pickleclone.ui.resources.peer_not_found
import app.pickleclone.ui.resources.peer_reject_action_message
import app.pickleclone.ui.resources.peer_reject_action_title
import app.pickleclone.ui.resources.peer_reject_message
import app.pickleclone.ui.resources.peer_reject_send
import app.pickleclone.ui.resources.peer_reject_text
import app.pickleclone.ui.resources.peer_reject_title
import app.pickleclone.ui.resources.peer_send_failed
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

/** 상대에게 전하는 글의 길이 한도(명세 05 §5). */
internal const val PEER_TEXT_MAX = 500

/** 실패한 까닭. `server` 는 서버가 준 글(있으면 그것을 보인다). */
internal data class Failure(val res: StringResource, val server: String? = null)

internal fun ApiResult<*>.failure(): Failure? = when (this) {
    is ApiResult.Ok -> null
    is ApiResult.NetworkError -> Failure(Res.string.peer_send_failed)
    is ApiResult.Failure -> when (status) {
        404, 409 -> Failure(Res.string.peer_changed)
        400 -> Failure(Res.string.peer_send_failed, error?.message?.ifBlank { null })
        else -> Failure(Res.string.peer_send_failed)
    }
}

internal class Loaded<T>(val value: T?, val failure: StringResource?, val reload: () -> Unit)

/** 화면을 열 때와 [PeerTalk.changes] 마다 다시 받는다. 다시 받다 실패하면 보이던 것을 둔다. */
@Composable
internal fun <T> rememberLoaded(talk: PeerTalk, key: String, load: suspend () -> ApiResult<T>): Loaded<T> {
    var version by remember(key) { mutableIntStateOf(0) }
    var value by remember(key) { mutableStateOf<T?>(null) }
    var failure by remember(key) { mutableStateOf<StringResource?>(null) }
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
                failure = Res.string.peer_not_found
            } else if (value == null) failure = Res.string.peer_load_failed
            is ApiResult.NetworkError -> if (value == null) failure = Res.string.peer_load_failed
        }
    }
    return Loaded(value, failure) { version++ }
}

internal const val INBOX_KEY = "inbox"

@Composable
internal fun LoadingOrFailed(failure: StringResource?, onRetry: () -> Unit) {
    if (failure == null) {
        Box(Modifier.fillMaxSize(), Alignment.Center) { Progress() }
    } else {
        LoadFailed(stringResource(failure), onRetry.takeIf { failure != Res.string.peer_not_found })
    }
}

/** 뒤로+제목 머리와 본문. */
@Composable
internal fun PeerPage(title: String, onBack: () -> Unit, actions: @Composable RowScope.() -> Unit = {}, onTitle: (() -> Unit)? = null, content: @Composable () -> Unit) {
    Column(Modifier.fillMaxSize()) {
        ScreenHeader(title, onBack = onBack, line = true, actions = actions, onTitle = onTitle)
        content()
    }
}

@Composable
internal fun FailureDialog(failure: Failure?, onDismiss: () -> Unit) {
    if (failure == null) return
    PickleConfirmDialog(
        title = stringResource(Res.string.peer_failed_title),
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
        title = stringResource(if (actionFor == null) Res.string.peer_reject_title else Res.string.peer_reject_action_title),
        message = if (actionFor == null) stringResource(Res.string.peer_reject_message) else stringResource(Res.string.peer_reject_action_message, actionFor),
        confirm = stringResource(Res.string.peer_reject_send),
        dismiss = stringResource(Res.string.peer_back),
        danger = true,
        onDismiss = onDismiss,
        onConfirm = { onReject(text.trim().ifEmpty { null }) },
        content = if (actionFor == null) {
            { PickleField(text, { text = it.take(PEER_TEXT_MAX) }, stringResource(Res.string.peer_reject_text), singleLine = false) }
        } else {
            null
        },
    )
}

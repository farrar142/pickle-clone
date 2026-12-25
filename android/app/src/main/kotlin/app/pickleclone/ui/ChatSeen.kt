package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.chatSeen
import app.pickleclone.ui.proactive.LocalProactive

/**
 * 채팅이 앞에 보일 때와 보이는 채로 새 말이 올 때 서버에 알린다(명세 11 §11).
 * 모르는 앞 서버(404)에는 다시 묻지 않는다. 못 보낸 것은 다음 때에 간다.
 */
@Composable
internal fun ReportChatSeen(lastKey: String?) {
    val server = LocalProactive.current.server ?: return
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val last by rememberUpdatedState(lastKey)
    LaunchedEffect(server, lifecycle) {
        var unknown = false
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            snapshotFlow { last }.collect {
                if (unknown) return@collect
                val r = server.sessions.authorized { token -> server.api.chatSeen(token) }
                unknown = r is ApiResult.Failure && r.status == 404
            }
        }
    }
}

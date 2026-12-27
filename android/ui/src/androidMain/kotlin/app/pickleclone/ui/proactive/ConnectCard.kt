package app.pickleclone.ui.proactive

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import app.pickleclone.designsystem.Text
import app.pickleclone.interpreter.BundleAction
import app.pickleclone.interpreter.BundleView
import app.pickleclone.interpreter.Value
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ConnectRequest
import app.pickleclone.protocol.answerAction
import app.pickleclone.ui.BundleCardFrame
import app.pickleclone.ui.cardStatus
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.connect_dismiss_failed
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

internal const val CONNECT_CARD_READY = true

/** `connect-card@1` (#470). */
@Composable
internal fun ConnectCard(card: ProactiveCard, ready: Boolean = CONNECT_CARD_READY, naverReady: Boolean = NAVER_CONNECT_READY) {
    val naver = (card.state as? Value.Obj)?.fields?.get("provider") == Value.Str(ConnectRequest.NAVER)
    val server = LocalProactive.current.server
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    BundleCardFrame(card.state.cardStatus()) { frame ->
        BundleView(
            card.bundle,
            card.state,
            card.now,
            onAction = { action ->
                if (server == null || !card.armed()) return@BundleView
                when (action) {
                    is BundleAction.OpenConnect -> server.connect.open(ConnectRequest(action.provider, actionId = action.actionId))
                    is BundleAction.DismissAction -> if (!busy) {
                        busy = true
                        failed = false
                        scope.launch {
                            failed = server.sessions.authorized { server.api.answerAction(it, action.actionId, approve = false, action.version) } !is ApiResult.Ok
                            busy = false
                        }
                    }
                    else -> Unit
                }
            },
            frame = frame,
            types = cardTypes(ready && (naverReady || !naver)),
        )
        if (failed) Text(stringResource(Res.string.connect_dismiss_failed), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
    }
}

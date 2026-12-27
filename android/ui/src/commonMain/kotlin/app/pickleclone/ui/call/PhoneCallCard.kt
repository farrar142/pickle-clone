package app.pickleclone.ui.call

import app.pickleclone.ui.resources.not_yet_ios
import app.pickleclone.ui.LocalNotYet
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
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.answerAction
import app.pickleclone.ui.BundleCardFrame
import app.pickleclone.ui.cardStatus
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveCard
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.card_band_permission
import app.pickleclone.ui.resources.connect_dismiss_failed
import app.pickleclone.ui.resources.phone_dial_failed
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

/** `phone-call-card`: 연습 전화 허락 카드(명세 07 §8). */
@Composable
internal fun PhoneCallCard(card: ProactiveCard) {
    val ui = LocalProactive.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failed by remember(card.state) { mutableStateOf<StringResource?>(null) }
    // 받을 화면이 없는 앱에서는 걸지 않는다.
    val notYet = LocalNotYet.current
    fun answer(actionId: String, approve: Boolean, version: Int) {
        val server = ui.server ?: return
        if (busy || !card.armed()) return
        if (approve && notYet) {
            failed = Res.string.not_yet_ios
            return
        }
        busy = true
        failed = null
        scope.launch {
            val result = server.sessions.authorized { server.api.answerAction(it, actionId, approve, version) }
            if (result !is ApiResult.Ok) failed = if (approve) Res.string.phone_dial_failed else Res.string.connect_dismiss_failed
            busy = false
        }
    }
    // 실패(하루 횟수)는 다시 고를 것이 없어 끝난 카드다.
    val status = if (card.state.cardStatus() == "open") "open" else "done"
    BundleCardFrame(status, Res.string.card_band_permission) { frame ->
        BundleView(
            card.bundle,
            card.state,
            card.now,
            onAction = { action ->
                when (action) {
                    is BundleAction.ApproveAction -> answer(action.actionId, true, action.version)
                    is BundleAction.DismissAction -> answer(action.actionId, false, action.version)
                    else -> Unit
                }
            },
            frame = frame,
        )
        failed?.let { Text(stringResource(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
    }
}

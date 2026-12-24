package kr.co.sandcorp.pickle.ui.call

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.interpreter.BundleAction
import kr.co.sandcorp.pickle.interpreter.BundleView
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.answerAction
import kr.co.sandcorp.pickle.ui.BundleCardFrame
import kr.co.sandcorp.pickle.ui.cardStatus
import kr.co.sandcorp.pickle.ui.proactive.LocalProactive
import kr.co.sandcorp.pickle.ui.proactive.ProactiveCard

/** `phone-call-card`: 연습 전화 허락 카드(명세 07 §8). */
@Composable
internal fun PhoneCallCard(card: ProactiveCard) {
    val ui = LocalProactive.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failed by remember(card.state) { mutableStateOf<Int?>(null) }
    fun answer(actionId: String, approve: Boolean, version: Int) {
        val server = ui.server ?: return
        if (busy || !card.armed()) return
        busy = true
        failed = null
        scope.launch {
            val result = server.sessions.authorized { server.api.answerAction(it, actionId, approve, version) }
            if (result !is ApiResult.Ok) failed = if (approve) R.string.phone_dial_failed else R.string.connect_dismiss_failed
            busy = false
        }
    }
    // 실패(하루 횟수)는 다시 고를 것이 없어 끝난 카드다.
    val status = if (card.state.cardStatus() == "open") "open" else "done"
    BundleCardFrame(status, R.string.card_band_permission) { frame ->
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

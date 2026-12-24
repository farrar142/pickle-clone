package app.pickleclone.ui.proactive

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import kotlinx.coroutines.launch
import app.pickleclone.R
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.Text
import app.pickleclone.interpreter.BundleAction
import app.pickleclone.interpreter.BundleView
import app.pickleclone.interpreter.Value
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.answerAction
import app.pickleclone.protocol.draftRule
import app.pickleclone.ui.BundleCardFrame
import app.pickleclone.ui.cardStatus

/**
 * `offer-card@1`: 자동화를 권하는 카드. 번들의 단추는 옛 앱도 누를 수 있게 `answerPermission` 이고,
 * 이 앱은 REST 로 답한다. 「시각 바꾸기」는 시각을 골라 받는다.
 */
@Composable
internal fun OfferCard(card: ProactiveCard) {
    val ui = LocalProactive.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failed by remember(card.state) { mutableStateOf(false) }
    var picking by rememberSaveable { mutableStateOf(false) }
    val version = ((card.state as? Value.Obj)?.fields?.get("version") as? Value.Num)?.v?.toInt() ?: 0

    fun answer(actionId: String, approve: Boolean, time: String? = null) {
        val server = ui.server ?: return
        if (busy) return
        busy = true
        failed = false
        scope.launch {
            val result = server.sessions.authorized { server.api.answerAction(it, actionId, approve, version, time) }
            failed = result !is ApiResult.Ok
            busy = false
        }
    }

    var picked by rememberSaveable { mutableStateOf("") }
    var actionId by rememberSaveable { mutableStateOf("") }
    BundleCardFrame(card.state.cardStatus()) { frame ->
        BundleView(
            card.bundle,
            card.state,
            card.now,
            onAction = { action ->
                if (action is BundleAction.AnswerPermission && card.armed()) {
                    when (action.optionId) {
                        "daily" -> answer(action.requestId, true)
                        "decline" -> answer(action.requestId, false)
                        "time" -> {
                            actionId = action.requestId
                            picked = ""
                            picking = true
                        }
                    }
                }
            },
            frame = frame,
        )
        if (failed) Text(stringResource(R.string.offer_failed), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
    }

    if (picking) {
        val time = draftRule("daily", picked, "", 1, "", null)?.time
        PickleConfirmDialog(
            title = stringResource(R.string.offer_time_title),
            dismiss = stringResource(R.string.cancel),
            confirm = stringResource(R.string.offer_time_confirm),
            confirmEnabled = time != null,
            onDismiss = { picking = false },
            onConfirm = {
                picking = false
                answer(actionId, true, time)
            },
        ) {
            TimeField(picked) { picked = it }
        }
    }
}

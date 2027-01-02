package app.pickleclone.ui.proactive

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import app.pickleclone.designsystem.PickleTimeDialog
import app.pickleclone.designsystem.Text
import app.pickleclone.interpreter.BundleAction
import app.pickleclone.interpreter.BundleView
import app.pickleclone.interpreter.Value
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.answerAction
import app.pickleclone.ui.BundleCardFrame
import app.pickleclone.ui.cardStatus
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.offer_failed
import app.pickleclone.ui.resources.offer_time_confirm
import app.pickleclone.ui.resources.offer_time_title
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/** 「매일 아침 받기」의 시각(서버의 기본값). 시각 고르기는 여기서 시작한다. */
private const val OFFER_DEFAULT_TIME = "08:54"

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
                            picking = true
                        }
                    }
                }
            },
            frame = frame,
        )
        if (failed) Text(stringResource(Res.string.offer_failed), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
    }

    if (picking) {
        PickleTimeDialog(
            title = stringResource(Res.string.offer_time_title),
            initial = OFFER_DEFAULT_TIME,
            confirm = stringResource(Res.string.offer_time_confirm),
            onConfirm = {
                picking = false
                answer(actionId, true, it)
            },
            dismiss = stringResource(Res.string.cancel),
            onDismiss = { picking = false },
        )
    }
}

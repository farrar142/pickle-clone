package app.pickleclone.ui.proactive

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import app.pickleclone.designsystem.Text
import app.pickleclone.interpreter.Value
import app.pickleclone.interpreter.BundleAction
import app.pickleclone.interpreter.BundleView
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.answerAction
import app.pickleclone.ui.BundleCardFrame
import app.pickleclone.ui.cardStatus
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.calendar_add_failed
import app.pickleclone.ui.resources.calendar_other_device
import app.pickleclone.ui.resources.connect_dismiss_failed
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

internal const val CALENDAR_ADD_CARD_READY = true

/**
 * `calendar-add-card@1` (#474) 와 `suggestion-card@1`. 누르기 전에 접근을 갱신한다: 서버는 접근이 켜져 있어야 캘린더에 넣고 메일을 읽는다.
 * [approveFailed] 는 누름이 닿지 않았을 때의 글이다.
 */
@Composable
internal fun CalendarAddCard(card: ProactiveCard, approveFailed: StringResource = Res.string.calendar_add_failed) {
    val ui = LocalProactive.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failed by remember(card.state) { mutableStateOf<StringResource?>(null) }
    fun answer(actionId: String, approve: Boolean, version: Int) {
        val server = ui.server ?: return
        if (busy || !card.armed()) return
        busy = true
        failed = null
        scope.launch {
            // 갱신에 실패해도 보낸다. 접근이 꺼져 있으면 서버가 카드에 까닭을 적는다.
            if (approve) ui.keepAccess()
            val result = server.sessions.authorized { server.api.answerAction(it, actionId, approve, version) }
            if (result !is ApiResult.Ok) {
                failed = when {
                    result is ApiResult.Failure && result.error?.code == "other_device" -> Res.string.calendar_other_device
                    approve -> approveFailed
                    else -> Res.string.connect_dismiss_failed
                }
            }
            busy = false
        }
    }
    // 이미 바로 한 일의 카드(「되돌리기」)는 결정할 카드가 아니라 끝난 카드다.
    val done = (card.state as? Value.Obj)?.fields?.get("undo") == Value.Bool(true) && card.state.cardStatus() == "open"
    BundleCardFrame(card.state.cardStatus().takeUnless { done }) { frame ->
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
            types = cardTypes(CALENDAR_ADD_CARD_READY),
        )
        failed?.let { Text(stringResource(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
    }
}

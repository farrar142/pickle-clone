package kr.co.sandcorp.pickle.ui.proactive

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
import kr.co.sandcorp.pickle.ui.BundleCardFrame
import kr.co.sandcorp.pickle.ui.cardStatus
import kr.co.sandcorp.pickle.interpreter.BundleAction
import kr.co.sandcorp.pickle.interpreter.BundleView
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.answerAction

internal const val CALENDAR_ADD_CARD_READY = true

/** `calendar-add-card@1` (#474). 넣기 전에 접근을 갱신한다: 서버는 접근이 켜져 있어야 캘린더에 넣는다. */
@Composable
internal fun CalendarAddCard(card: ProactiveCard) {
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
            // 갱신에 실패해도 보낸다. 접근이 꺼져 있으면 서버가 카드에 까닭을 적는다.
            if (approve) ui.keepAccess()
            val result = server.sessions.authorized { server.api.answerAction(it, actionId, approve, version) }
            if (result !is ApiResult.Ok) failed = if (approve) R.string.calendar_add_failed else R.string.connect_dismiss_failed
            busy = false
        }
    }
    BundleCardFrame(card.state.cardStatus()) { frame ->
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

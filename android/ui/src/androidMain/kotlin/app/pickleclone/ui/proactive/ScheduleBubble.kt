package app.pickleclone.ui.proactive

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.deleteSchedule
import app.pickleclone.protocol.scheduleRuns
import app.pickleclone.protocol.schedules
import app.pickleclone.ui.call.PhoneRecordLink
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.external_content
import app.pickleclone.ui.resources.schedules_delete
import app.pickleclone.ui.resources.schedules_delete_confirm
import app.pickleclone.ui.resources.schedules_delete_title
import app.pickleclone.ui.resources.schedules_delete_warning
import app.pickleclone.ui.resources.schedules_remove
import app.pickleclone.ui.resources.schedules_remove_briefing
import app.pickleclone.ui.resources.schedules_remove_failed
import app.pickleclone.ui.resources.schedules_removed
import app.pickleclone.ui.resources.schedules_stop_briefing
import app.pickleclone.ui.resources.schedules_stop_briefing_confirm
import app.pickleclone.ui.resources.schedules_stop_briefing_failed
import app.pickleclone.ui.resources.schedules_stop_briefing_warning
import app.pickleclone.ui.resources.schedules_stopped_briefing
import kotlinx.coroutines.flow.onSubscription
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import org.jetbrains.compose.resources.stringResource

/** 「예약했어요」처럼 만든 것을 알리는 피클의 말은 `body.scheduleId` 를 싣는다. */
private val ChatItem.scheduleId: String?
    get() = if (role == "pickle") (body["scheduleId"] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() } else null

private val ChatItem.isBriefing: Boolean
    get() = (body["scheduleKind"] as? JsonPrimitive)?.contentOrNull == "briefing"

/** 말풍선 아래 자리: 바깥 내용 표시, 「자동으로 만든 것」의 지우기. */
@Composable
fun BubbleExtras(item: ChatItem) {
    if (item.external) {
        Text(stringResource(Res.string.external_content), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    PhoneRecordLink(item)
    AutomationBubble(item)
    val id = item.scheduleId ?: return
    val ui = LocalProactive.current
    val server = ui.server?.takeIf { ui.ready.schedules } ?: return
    val scope = rememberCoroutineScope()
    var removed by rememberSaveable(id) { mutableStateOf(false) }
    var checked by rememberSaveable(id) { mutableStateOf(false) }
    var confirming by rememberSaveable(id) { mutableStateOf(false) }
    var failed by remember(id) { mutableStateOf(false) }
    // 화면·다른 기기·채팅 어디서 지웠든 서버에 묻는다. 끝난 예약은 목록에 없어서, 지운 것만 404 인 기록 주소를 본다.
    LaunchedEffect(server, id) {
        suspend fun check() {
            val r = server.sessions.authorized { server.api.scheduleRuns(it, id) }
            if (r is ApiResult.Failure && r.status == 404 && r.error?.code == "not_found") removed = true
            checked = true
        }
        server.events.onSubscription { check() }.collect {
            if (it.type == "schedule.updated" && (it.payload["scheduleId"] as? JsonPrimitive)?.contentOrNull == id) check()
        }
    }
    if (removed) {
        Text(stringResource(if (item.isBriefing) Res.string.schedules_stopped_briefing else Res.string.schedules_removed), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        return
    }
    if (!checked) return
    var target by rememberSaveable(id) { mutableStateOf<String?>(null) }
    PickleButton(
        stringResource(if (item.isBriefing) Res.string.schedules_remove_briefing else Res.string.schedules_remove),
        // 말풍선에는 예약 이름이 없어 목록에서 찾는다. 끝난 예약이거나 못 읽으면 이름 없이 묻는다.
        onClick = {
            if (item.isBriefing) confirming = true else scope.launch {
                val r = server.sessions.authorized { server.api.schedules(it) }
                target = (r as? ApiResult.Ok)?.value?.firstOrNull { it.id == id }?.title
                confirming = true
            }
        },
        kind = if (item.isBriefing) ButtonKind.Text else ButtonKind.TextDanger,
    )
    if (failed) Text(stringResource(if (item.isBriefing) Res.string.schedules_stop_briefing_failed else Res.string.schedules_remove_failed), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.error)
    if (confirming) {
        PickleConfirmDialog(
            title = when {
                item.isBriefing -> stringResource(Res.string.schedules_stop_briefing_confirm)
                else -> target?.let { stringResource(Res.string.schedules_delete_title, it) } ?: stringResource(Res.string.schedules_delete_confirm)
            },
            message = stringResource(if (item.isBriefing) Res.string.schedules_stop_briefing_warning else Res.string.schedules_delete_warning),
            confirm = stringResource(if (item.isBriefing) Res.string.schedules_stop_briefing else Res.string.schedules_delete),
            dismiss = stringResource(Res.string.cancel),
            danger = !item.isBriefing,
            onDismiss = { confirming = false },
            onConfirm = {
                confirming = false
                failed = false
                scope.launch {
                    val r = server.sessions.authorized { server.api.deleteSchedule(it, id) }
                    // 다른 데서 이미 지운 것(404)도 지운 것이다.
                    if (r is ApiResult.Ok || (r is ApiResult.Failure && r.status == 404)) removed = true else failed = true
                }
            },
        )
    }
}

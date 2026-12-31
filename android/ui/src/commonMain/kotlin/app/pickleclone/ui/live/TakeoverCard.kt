package app.pickleclone.ui.live

import app.pickleclone.ui.elapsedMillis
import kotlin.time.Instant
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.ui.resources.takeover_card_title
import app.pickleclone.ui.resources.takeover_dismiss_keep
import app.pickleclone.ui.resources.takeover_dismiss_message
import app.pickleclone.ui.resources.takeover_dismiss_title
import app.pickleclone.ui.resources.takeover_reopen
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.CardState
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.ResultKind
import app.pickleclone.designsystem.ResultLine
import app.pickleclone.designsystem.StatusCard
import app.pickleclone.designsystem.Text
import app.pickleclone.interpreter.ResolvedNode
import app.pickleclone.interpreter.Value
import app.pickleclone.live.TakeoverAnswer
import app.pickleclone.protocol.LiveCountdown
import app.pickleclone.ui.LocalCardArmed
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.takeover_band
import app.pickleclone.ui.resources.takeover_capped_label
import app.pickleclone.ui.resources.takeover_continue
import app.pickleclone.ui.resources.takeover_dismiss
import app.pickleclone.ui.resources.takeover_done
import app.pickleclone.ui.resources.takeover_open
import app.pickleclone.ui.resources.takeover_reason
import app.pickleclone.ui.resources.takeover_retry
import app.pickleclone.ui.resources.takeover_send_failed
import app.pickleclone.ui.resources.takeover_time_label
import app.pickleclone.ui.resources.takeover_unknown_host
import app.pickleclone.ui.resources.takeover_warning
import app.pickleclone.ui.resources.vault_update_app
import org.jetbrains.compose.resources.stringResource

internal const val TAKEOVER_NODE = "Takeover"

/** 카드가 부르는 것. `canOpen` 은 빌드에 live 주소가 있는가. */
data class TakeoverCardActions(
    val canOpen: Boolean = false,
    val onOpen: (requestId: String, host: String) -> Unit = { _, _ -> },
    val onAnswer: (requestId: String, done: Boolean) -> Unit = { _, _ -> },
    val answers: Map<String, TakeoverAnswer> = emptyMap(),
    /** 이 앱이 열어 본 화면의 마감(요청별). 넘겨받은 카드에는 서버의 `holdUntil` 이 없다. */
    val countdowns: Map<String, LiveCountdown> = emptyMap(),
    /** [LiveCountdown.endsAtMs] 의 시계. */
    val clock: () -> Long = { elapsedMillis() },
    /** 카드 제목의 피클 이름. 없으면 호스트가 제목이다. */
    val pickleName: String = "",
    /** 시간이 지나 닫힌 화면을 다시 열어 달라고 말한다. */
    val onReopen: (() -> Unit)? = null,
    /** 일하는 동안 진행 내역에서 화면을 열어 본다. */
    val onView: (taskId: String) -> Unit = {},
)

/**
 * `takeover-card@1`(넷째 조각 명세 §8). 서버는 호스트·이유·상태만 정하고 단추와 경고는 여기 고정돼 있다.
 * `holdUntil` 이 비면 넘겨받은(화면을 연 적이 있는) 요청이다. 서버가 들고 있어 앱을 다시 켜도 같다.
 */
@Composable
fun TakeoverCard(node: ResolvedNode, now: String, actions: TakeoverCardActions) {
    fun text(key: String) = (node.props[key] as? Value.Str)?.v?.takeIf { it.isNotEmpty() }
    val requestId = text("requestId")
    val status = text("status")
    val armed = LocalCardArmed.current
    if (requestId == null || status == null) {
        StatusCard(CardState.Waiting) { Text(stringResource(Res.string.vault_update_app), style = MaterialTheme.typography.bodyMedium) }
        return
    }
    val open = status == "open"
    StatusCard(if (open) CardState.Ask else CardState.Done, band = if (open) stringResource(Res.string.takeover_band) else null) {
        val host = text("host").orEmpty()
        Column {
            val shownHost = host.ifEmpty { stringResource(Res.string.takeover_unknown_host) }
            if (actions.pickleName.isNotEmpty()) {
                Text(stringResource(Res.string.takeover_card_title, actions.pickleName), style = MaterialTheme.typography.titleLarge)
                Text(shownHost, style = MaterialTheme.typography.bodyMedium)
            } else {
                Text(shownHost, style = MaterialTheme.typography.titleLarge)
            }
            text("reason")?.let { Text(stringResource(Res.string.takeover_reason, it), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        if (!open) {
            text("doneText")?.let { ResultLine(if (status == "done") ResultKind.Answered else ResultKind.Declined, app.pickleclone.ui.storedText(it)) }
            if (status == "expired") actions.onReopen?.let { reopen -> PickleButton(stringResource(Res.string.takeover_reopen), { if (armed()) reopen() }, Modifier.fillMaxWidth(), ButtonKind.Outline, enabled = armed()) }
            return@StatusCard
        }
        val holdUntil = text("holdUntil")
        val opened = holdUntil == null
        if (holdUntil == null) {
            actions.countdowns[requestId]?.let { TimeRow(((it.endsAtMs - actions.clock()) / 1000).coerceAtLeast(0), it.capped) }
        } else {
            secondsBetween(now, holdUntil)?.let { TimeRow(it, capped = false) }
        }
        ErrorBox(stringResource(Res.string.takeover_warning))
        val answer = actions.answers[requestId]
        val idle = answer == null || answer.failed
        var confirming by remember(requestId) { mutableStateOf(false) }
        if (confirming) {
            DismissConfirm(
                onConfirm = {
                    confirming = false
                    actions.onAnswer(requestId, false)
                },
                onDismiss = { confirming = false },
            )
        }
        Column(verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            val wide = Modifier.fillMaxWidth()
            if (opened) PickleButton(stringResource(Res.string.takeover_done), { if (armed()) actions.onAnswer(requestId, true) }, wide, enabled = idle && armed())
            PickleButton(
                stringResource(if (opened) Res.string.takeover_continue else Res.string.takeover_open),
                { if (armed()) actions.onOpen(requestId, host) },
                wide,
                if (opened) ButtonKind.Outline else ButtonKind.Primary,
                enabled = actions.canOpen && idle && armed(),
            )
            PickleButton(stringResource(Res.string.takeover_dismiss), { if (armed()) confirming = true }, wide, ButtonKind.TextDanger, enabled = idle && armed())
        }
        if (answer?.failed == true) SendFailed(answer.done) { actions.onAnswer(requestId, answer.done) }
    }
}

/** 「그만두기」는 한 번 더 묻는다. */
@Composable
internal fun DismissConfirm(onConfirm: () -> Unit, onDismiss: () -> Unit) {
    PickleConfirmDialog(
        title = stringResource(Res.string.takeover_dismiss_title),
        confirm = stringResource(Res.string.takeover_dismiss),
        onConfirm = onConfirm,
        onDismiss = onDismiss,
        message = stringResource(Res.string.takeover_dismiss_message),
        dismiss = stringResource(Res.string.takeover_dismiss_keep),
        danger = true,
    )
}

/** 남은 시간 한 줄. 상한에 걸리면 이름이 「최대」. 1분 아래면 강조. */
@Composable
private fun TimeRow(seconds: Long, capped: Boolean) {
    val color = if (seconds < SOON_SECONDS) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface
    Column {
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Row(Modifier.fillMaxWidth().padding(vertical = PickleTheme.spacing.sm), verticalAlignment = Alignment.CenterVertically) {
            Text(
                stringResource(if (capped) Res.string.takeover_capped_label else Res.string.takeover_time_label),
                Modifier.weight(1f),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(clock(seconds), style = MaterialTheme.typography.titleLarge, color = color)
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    }
}

/** 답을 보내지 못했다: 무엇이 안 갔는지와 「다시 시도」. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun SendFailed(done: Boolean, modifier: Modifier = Modifier, onRetry: () -> Unit) {
    FlowRow(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End, itemVerticalAlignment = Alignment.CenterVertically) {
        ErrorBox(stringResource(Res.string.takeover_send_failed, stringResource(if (done) Res.string.takeover_done else Res.string.takeover_dismiss)))
        PickleButton(stringResource(Res.string.takeover_retry), onRetry, kind = ButtonKind.Text)
    }
}

/** `holdUntil` 까지 남은 초. 읽을 수 없으면 null(그리는 중의 오류가 앱을 죽이지 않게). */
private fun secondsBetween(now: String, until: String): Long? =
    runCatching { (Instant.parse(until).toEpochMilliseconds() - Instant.parse(now).toEpochMilliseconds()).coerceAtLeast(0) / 1000 }.getOrNull()

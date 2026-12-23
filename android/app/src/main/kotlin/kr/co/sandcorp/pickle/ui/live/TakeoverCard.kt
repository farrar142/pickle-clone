package kr.co.sandcorp.pickle.ui.live

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import java.time.Instant
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.interpreter.ResolvedNode
import kr.co.sandcorp.pickle.interpreter.Value
import kr.co.sandcorp.pickle.live.TakeoverAnswer
import kr.co.sandcorp.pickle.protocol.LiveCountdown
import kr.co.sandcorp.pickle.ui.LocalCardArmed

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
    val clock: () -> Long = { android.os.SystemClock.elapsedRealtime() },
)

/** `takeover-card@1`(넷째 조각 명세 §8). 서버는 호스트·이유·상태만 정하고 단추와 경고는 여기 고정돼 있다. */
@Composable
internal fun TakeoverCard(node: ResolvedNode, now: String, actions: TakeoverCardActions) {
    fun text(key: String) = (node.props[key] as? Value.Str)?.v?.takeIf { it.isNotEmpty() }
    val requestId = text("requestId")
    val status = text("status")
    val armed = LocalCardArmed.current
    Surface(
        Modifier.fillMaxWidth(),
        shape = PickleTheme.shapes.card,
        color = PickleTheme.colors.bubbleAgent,
        contentColor = PickleTheme.colors.onBubbleAgent,
        tonalElevation = PickleTheme.elevation.flat,
    ) {
        Column(Modifier.padding(PickleTheme.spacing.cardPadding), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            if (requestId == null || status == null) {
                Text(stringResource(R.string.vault_update_app), style = MaterialTheme.typography.bodyMedium)
                return@Column
            }
            val host = text("host").orEmpty()
            Text(host.ifEmpty { stringResource(R.string.takeover_unknown_host) }, style = MaterialTheme.typography.titleMedium)
            text("reason")?.let { Text(stringResource(R.string.takeover_reason, it), style = MaterialTheme.typography.bodyMedium) }
            if (status != "open") {
                text("doneText")?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                return@Column
            }
            val holdUntil = text("holdUntil")
            if (holdUntil == null) {
                Text(stringResource(R.string.takeover_driving), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                actions.countdowns[requestId]?.let { TimeLeft(((it.endsAtMs - actions.clock()) / 1000).coerceAtLeast(0), it.capped) }
            } else {
                secondsBetween(now, holdUntil)?.let { TimeLeft(it, capped = false) }
            }
            Text(stringResource(R.string.takeover_warning), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            val answer = actions.answers[requestId]
            val idle = answer == null || answer.failed
            Button(
                onClick = { if (armed()) actions.onOpen(requestId, host) },
                enabled = actions.canOpen && idle && armed(),
                modifier = Modifier.fillMaxWidth(),
            ) { Text(stringResource(R.string.takeover_open)) }
            Row(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                OutlinedButton(onClick = { if (armed()) actions.onAnswer(requestId, true) }, enabled = idle && armed(), modifier = Modifier.weight(1f)) {
                    Text(stringResource(R.string.takeover_done))
                }
                OutlinedButton(onClick = { if (armed()) actions.onAnswer(requestId, false) }, enabled = idle && armed(), modifier = Modifier.weight(1f)) {
                    Text(stringResource(R.string.takeover_dismiss))
                }
            }
            if (answer?.failed == true) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.takeover_send_failed), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                    TextButton(onClick = { actions.onAnswer(requestId, answer.done) }) { Text(stringResource(R.string.takeover_retry)) }
                }
            }
        }
    }
}

/** `holdUntil` 까지 남은 초. 읽을 수 없으면 null(그리는 중의 오류가 앱을 죽이지 않게). */
private fun secondsBetween(now: String, until: String): Long? =
    runCatching { (Instant.parse(until).toEpochMilli() - Instant.parse(now).toEpochMilli()).coerceAtLeast(0) / 1000 }.getOrNull()

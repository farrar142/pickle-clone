package kr.co.sandcorp.pickle.ui.call

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import java.time.Instant
import java.time.format.DateTimeParseException
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.longOrNull
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.call.CallPhase
import kr.co.sandcorp.pickle.designsystem.PickleIcons
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.ChatItem

/** 접은 통화: 채팅 위쪽의 작은 카드. 누르면 통화 화면으로 돌아간다. */
@Composable
internal fun CollapsedCallCard() {
    val entry = LocalCall.current ?: return
    val ui = entry.calls.state.collectAsState().value ?: return
    if (!ui.collapsed || ui.phase == CallPhase.Ended) return
    val scheme = MaterialTheme.colorScheme
    Surface(
        onClick = entry.calls::expand,
        modifier = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal),
        shape = PickleTheme.shapes.card,
        color = scheme.primaryContainer,
        contentColor = scheme.onPrimaryContainer,
    ) {
        Row(Modifier.padding(start = PickleTheme.spacing.cardPadding, end = PickleTheme.spacing.sm), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f).padding(vertical = PickleTheme.spacing.sm)) {
                Text(ui.pickleName, style = MaterialTheme.typography.titleSmall)
                Text(
                    when (ui.phase) {
                        CallPhase.Connecting -> stringResource(R.string.call_connecting)
                        CallPhase.Reconnecting -> stringResource(R.string.call_reconnecting)
                        else -> elapsed(ui.activeSince, entry.now)
                    },
                    style = MaterialTheme.typography.labelMedium,
                )
            }
            CardButton(if (ui.muted) R.drawable.ic_mic_off else PickleIcons.Mic, R.string.call_mute, ui.muted, entry.calls::toggleMute)
            CardButton(R.drawable.ic_call_end, R.string.call_end, false, { entry.calls.end() }, danger = true)
        }
    }
}

@Composable
private fun CardButton(icon: Int, label: Int, on: Boolean, onClick: () -> Unit, danger: Boolean = false) {
    val scheme = MaterialTheme.colorScheme
    val text = stringResource(label)
    IconButton(
        onClick = onClick,
        modifier = Modifier.heightIn(min = PickleTheme.sizes.touchTarget).semantics {
            contentDescription = text
            selected = on
        },
        colors = IconButtonDefaults.iconButtonColors(
            containerColor = if (on) scheme.primary else scheme.primaryContainer,
            contentColor = if (danger) scheme.error else if (on) scheme.onPrimary else scheme.onPrimaryContainer,
        ),
    ) {
        Icon(painterResource(icon), contentDescription = null, Modifier.size(PickleTheme.sizes.icon))
    }
}

private val ChatItem.callId: String? get() = ((body["voice"] as? JsonObject)?.get("callId") as? JsonPrimitive)?.content

/**
 * 통화마다 첫 말풍선의 key → 분. 분은 올림한 값이고 적어도 1이다. 서버가 통화를 닫으며 남긴 줄의 `callSeconds`(통화 길이)를 쓰고,
 * 그 줄이 없으면(통화 중) 첫 말과 끝 말 사이다.
 */
internal fun callHeads(items: List<ChatItem>): Map<String, Int> = items
    .filter { it.callId != null }
    .groupBy { it.callId }
    .values
    .associate { group ->
        val times = group.mapNotNull { instant(it.createdAt) }
        val length = group.firstNotNullOfOrNull { (it.body["callSeconds"] as? JsonPrimitive)?.longOrNull }
        val millis = length?.times(1_000) ?: if (times.isEmpty()) 0 else times.max() - times.min()
        group.first().key to ((millis + 59_999) / 60_000).toInt().coerceAtLeast(1)
    }

private fun instant(text: String): Long? = try {
    Instant.parse(text).toEpochMilli()
} catch (_: DateTimeParseException) {
    null
}

@Composable
internal fun CallHead(minutes: Int) {
    Text(
        stringResource(R.string.call_group, minutes),
        modifier = Modifier.fillMaxWidth().padding(top = PickleTheme.spacing.sm),
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
    )
}

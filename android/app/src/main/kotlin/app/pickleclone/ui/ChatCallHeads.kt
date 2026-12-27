package app.pickleclone.ui

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ChatItem
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.call_group
import app.pickleclone.ui.resources.call_group_open
import app.pickleclone.ui.resources.call_group_seconds
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.longOrNull
import org.jetbrains.compose.resources.stringResource

private val ChatItem.callId: String? get() = ((body["voice"] as? JsonObject)?.get("callId") as? JsonPrimitive)?.content

/**
 * 통화마다 첫 말풍선의 key → 연결된 뒤의 초. 서버가 통화를 닫으며 남긴 줄의 `callSeconds` 만 쓰고,
 * 그 줄이 아직 없으면(통화 중) null 이다.
 */
internal fun callHeads(items: List<ChatItem>): Map<String, Long?> = items
    .filter { it.callId != null }
    .groupBy { it.callId }
    .values
    .associate { group -> group.first().key to group.firstNotNullOfOrNull { (it.body["callSeconds"] as? JsonPrimitive)?.longOrNull } }

/** 1분 미만은 초로, 그 위는 올림한 분으로 적는다. */
@Composable
internal fun CallHead(seconds: Long?) {
    Text(
        when {
            seconds == null -> stringResource(Res.string.call_group_open)
            seconds < 60 -> stringResource(Res.string.call_group_seconds, seconds.coerceAtLeast(1))
            else -> stringResource(Res.string.call_group, (seconds + 59) / 60)
        },
        modifier = Modifier.fillMaxWidth().padding(top = PickleTheme.spacing.sm),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
    )
}

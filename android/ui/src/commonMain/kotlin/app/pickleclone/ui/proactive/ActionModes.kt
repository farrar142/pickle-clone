package app.pickleclone.ui.proactive

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.action_allow
import app.pickleclone.ui.resources.action_ask
import app.pickleclone.ui.resources.action_drive_edit
import app.pickleclone.ui.resources.action_drive_upload
import app.pickleclone.ui.resources.action_event_add
import app.pickleclone.ui.resources.action_event_change
import app.pickleclone.ui.resources.action_event_delete
import app.pickleclone.ui.resources.action_invite_reply
import app.pickleclone.ui.resources.action_mail_organize
import app.pickleclone.ui.resources.action_mail_trash
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource

/** 서버의 `ACTION_DEFAULTS` 열쇠와 화면 이름. */
internal val CALENDAR_ACTIONS = listOf(
    "eventAdd" to Res.string.action_event_add,
    "eventChange" to Res.string.action_event_change,
    "eventDelete" to Res.string.action_event_delete,
    "inviteReply" to Res.string.action_invite_reply,
)

internal val MAIL_ACTION_MODES = listOf(
    "mailOrganize" to Res.string.action_mail_organize,
    "mailTrash" to Res.string.action_mail_trash,
)

internal val DRIVE_ACTIONS = listOf(
    "driveUpload" to Res.string.action_drive_upload,
    "driveEdit" to Res.string.action_drive_edit,
)

/** 동작마다 「허용」「먼저 묻기」(명세 21 §7). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ActionModeRows(
    modes: Map<String, String>,
    actions: List<Pair<String, StringResource>>,
    enabled: Boolean,
    modifier: Modifier,
    onPick: (action: String, mode: String) -> Unit,
) {
    Column(modifier) {
        for ((action, label) in actions) {
            val mode = modes[action] ?: continue
            val name = stringResource(label)
            Text(name, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                for ((value, choice) in listOf("allow" to Res.string.action_allow, "ask" to Res.string.action_ask)) {
                    val text = stringResource(choice)
                    FilterChip(
                        selected = mode == value,
                        onClick = { if (mode != value) onPick(action, value) },
                        label = { Text(text) },
                        // 화면 읽기에는 어느 동작의 선택인지 함께 읽는다.
                        modifier = Modifier.semantics { contentDescription = "$name · $text" },
                        enabled = enabled,
                    )
                }
            }
        }
    }
}

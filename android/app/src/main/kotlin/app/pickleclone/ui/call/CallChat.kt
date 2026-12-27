package app.pickleclone.ui.call

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import app.pickleclone.call.CallPhase
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.call_connecting
import app.pickleclone.ui.resources.call_ongoing_time
import app.pickleclone.ui.resources.call_reconnecting
import org.jetbrains.compose.resources.stringResource

/** 접은 통화: 채팅 위쪽의 띠. 이름 자리를 누르면 통화 화면으로 돌아간다. */
@Composable
internal fun CollapsedCallCard() {
    val entry = LocalCall.current ?: return
    val ui = entry.calls.state.collectAsState().value ?: return
    if (!ui.collapsed || ui.phase == CallPhase.Ended) return
    val scheme = MaterialTheme.colorScheme
    Surface(Modifier.fillMaxWidth(), color = PickleTheme.colors.tonal, contentColor = scheme.onSurface) {
        Column {
            Column(
                Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = entry.calls::expand)
                    .padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
            ) {
                Text(ui.pickleName, style = MaterialTheme.typography.titleMedium)
                Text(
                    when (ui.phase) {
                        CallPhase.Connecting -> stringResource(Res.string.call_connecting)
                        CallPhase.Reconnecting -> stringResource(Res.string.call_reconnecting)
                        else -> stringResource(Res.string.call_ongoing_time, elapsed(ui.activeSince, entry.now))
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = scheme.onSurfaceVariant,
                )
            }
            CallBar(
                ui.speaker,
                entry.calls::toggleSpeaker,
                ui.muted,
                entry.calls::toggleMute,
                { entry.calls.end() },
                Modifier.padding(start = PickleTheme.spacing.screenHorizontal, end = PickleTheme.spacing.screenHorizontal, bottom = PickleTheme.spacing.sm),
            )
            HorizontalDivider(color = scheme.outlineVariant)
        }
    }
}

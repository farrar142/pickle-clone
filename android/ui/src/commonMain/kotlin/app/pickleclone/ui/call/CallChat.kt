package app.pickleclone.ui.call

import org.jetbrains.compose.resources.painterResource
import app.pickleclone.ui.resources.chat_menu
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.ui.resources.call_expand
import androidx.compose.ui.Alignment
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.material3.IconButton
import androidx.compose.material3.Icon
import androidx.compose.foundation.layout.Row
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

/** 왼쪽 메뉴를 연다. 메뉴가 없는 자리에서는 null. */
val LocalOpenMenu = compositionLocalOf<(() -> Unit)?> { null }

/** 접은 통화: 채팅 위쪽의 띠. 「펼치기」나 이름 자리를 누르면 통화 화면으로 돌아간다. */
@Composable
fun CollapsedCallCard() {
    val entry = LocalCall.current ?: return
    val ui = entry.calls.state.collectAsState().value ?: return
    if (!ui.collapsed || ui.phase == CallPhase.Ended) return
    val scheme = MaterialTheme.colorScheme
    Surface(Modifier.fillMaxWidth(), color = PickleTheme.colors.tonal, contentColor = scheme.onSurface) {
        Column {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(
                    Modifier.weight(1f).clickable(role = Role.Button, onClick = entry.calls::expand)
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
                PickleButton(stringResource(Res.string.call_expand), entry.calls::expand, kind = ButtonKind.Text)
                LocalOpenMenu.current?.let { open ->
                    IconButton(open) { Icon(painterResource(PickleIcons.Menu), contentDescription = stringResource(Res.string.chat_menu)) }
                }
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

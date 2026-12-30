package app.pickleclone.ui

import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SwitchRow
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.notifications_save_error
import app.pickleclone.ui.resources.notify_all
import app.pickleclone.ui.resources.notify_all_off
import app.pickleclone.ui.resources.notify_all_off_message
import app.pickleclone.ui.resources.notify_all_off_title
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/** 「모든 알림」(명세 16 §10). 끌 때만 묻는다. 저장하지 못하면 이전 값으로 돌린다. */
@Composable
internal fun AllNotificationsSwitch(on: Boolean, save: suspend (Boolean) -> Boolean, onChange: (Boolean) -> Unit) {
    var saving by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var asking by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val notifier = LocalNotifier.current
    fun set(next: Boolean) {
        onChange(next)
        saving = true
        failed = false
        scope.launch {
            if (!save(next)) {
                onChange(!next)
                failed = true
            } else if (!next) {
                notifier.clearTaskProgress()
            }
            saving = false
        }
    }
    SwitchRow(stringResource(Res.string.notify_all), checked = on, onCheckedChange = { if (it) set(true) else asking = true }, enabled = !saving)
    if (failed) ErrorBox(stringResource(Res.string.notifications_save_error), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md))
    if (asking) {
        PickleConfirmDialog(
            title = stringResource(Res.string.notify_all_off_title),
            message = stringResource(Res.string.notify_all_off_message),
            confirm = stringResource(Res.string.notify_all_off),
            dismiss = stringResource(Res.string.cancel),
            onDismiss = { asking = false },
            onConfirm = {
                asking = false
                set(false)
            },
        )
    }
}

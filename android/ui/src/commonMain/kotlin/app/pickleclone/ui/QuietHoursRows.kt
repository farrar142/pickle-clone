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
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleSheet
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SwitchRow
import app.pickleclone.protocol.QuietHours
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.notifications_quiet
import app.pickleclone.ui.resources.notifications_quiet_from
import app.pickleclone.ui.resources.notifications_quiet_to
import app.pickleclone.ui.resources.notifications_save_error
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

private fun clock(hour: Int) = "${hour.toString().padStart(2, '0')}:00"

/** 「조용한 시간」(명세 21 §16.21). 누르면 바로 저장하고, 실패하면 이전 값으로 돌린다. */
@Composable
internal fun QuietHoursRows(initial: QuietHours, save: suspend (QuietHours) -> Boolean) {
    var quiet by remember { mutableStateOf(initial) }
    var saving by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    /** 시를 고르는 중인 줄. true 면 시작이다. */
    var picking by remember { mutableStateOf<Boolean?>(null) }
    val scope = rememberCoroutineScope()
    fun set(next: QuietHours) {
        val before = quiet
        quiet = next
        saving = true
        failed = false
        scope.launch {
            if (!save(next)) {
                quiet = before
                failed = true
            }
            saving = false
        }
    }
    SwitchRow(stringResource(Res.string.notifications_quiet), checked = quiet.on, onCheckedChange = { set(quiet.copy(on = it)) }, enabled = !saving)
    if (quiet.on) {
        ListRow(stringResource(Res.string.notifications_quiet_from), detail = clock(quiet.from), onClick = { picking = true }, enabled = !saving)
        ListRow(stringResource(Res.string.notifications_quiet_to), detail = clock(quiet.to), onClick = { picking = false }, enabled = !saving)
    }
    if (failed) ErrorBox(stringResource(Res.string.notifications_save_error), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md))
    picking?.let { from ->
        PickleSheet(stringResource(if (from) Res.string.notifications_quiet_from else Res.string.notifications_quiet_to), { picking = null }) {
            // 시작과 끝이 같은 시는 고를 수 없다.
            for (hour in 0..23) {
                if (hour == if (from) quiet.to else quiet.from) continue
                ListRow(clock(hour), onClick = {
                    picking = null
                    set(if (from) quiet.copy(from = hour) else quiet.copy(to = hour))
                })
            }
        }
    }
}

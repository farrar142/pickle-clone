package app.pickleclone.ui.proactive

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.CalendarDevice
import app.pickleclone.protocol.CalendarDevices
import app.pickleclone.protocol.PhoneCalendarStore
import app.pickleclone.protocol.calendarDevices
import app.pickleclone.protocol.connections
import app.pickleclone.protocol.setPhoneActionMode
import app.pickleclone.protocol.disableCalendar
import app.pickleclone.protocol.enableCalendar
import app.pickleclone.protocol.phoneData
import app.pickleclone.protocol.setPhoneShare
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.connect_change_failed
import app.pickleclone.ui.resources.phone_calendar_connect
import app.pickleclone.ui.resources.phone_calendar_disconnect_message
import app.pickleclone.ui.resources.phone_calendar_disconnect_title
import app.pickleclone.ui.resources.phone_calendar_notice
import app.pickleclone.ui.resources.phone_calendar_title
import app.pickleclone.ui.resources.phonebook_denied
import app.pickleclone.ui.resources.phonebook_device
import app.pickleclone.ui.resources.phonebook_disconnect
import app.pickleclone.ui.resources.phonebook_offline
import app.pickleclone.ui.resources.phonebook_open_settings
import app.pickleclone.ui.resources.phonebook_this_device
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource

/** 채팅의 연결 카드가 여는 공급자 값(명세 15 §7). */
const val PHONE_CALENDAR_PROVIDER = "device-calendar"

/** OS 캘린더와 권한 창. 권한 창은 화면에서 띄워야 한다. */
interface PhoneCalendarPlatform : PhoneCalendarStore {
    /** 권한을 묻는 함수를 돌려준다. 답이 오면(허락이든 거절이든) [onAnswer]. */
    @Composable
    fun rememberAsk(onAnswer: () -> Unit): () -> Unit

    fun openSettings()
}

val LocalPhoneCalendar = staticCompositionLocalOf<PhoneCalendarPlatform?> { null }

/** 「연결된 앱 및 서비스」의 휴대폰 캘린더. 서버가 켜지 않았으면 그리지 않는다. */
@Composable
internal fun PhoneCalendarSection() {
    PhoneCalendarPage(header = true)
}

/** 연결·끊기. [onConnected] 는 이 휴대폰을 켠 뒤에 부른다. */
@Composable
internal fun PhoneCalendarPage(header: Boolean = false, onConnected: () -> Unit = {}) {
    val server = LocalProactive.current.server ?: return
    val platform = LocalPhoneCalendar.current ?: return
    var attempt by remember { mutableIntStateOf(0) }
    var data by remember { mutableStateOf<CalendarDevices?>(null) }
    var allowed by remember { mutableStateOf(platform.allowed()) }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        allowed = platform.allowed()
        attempt++
    }
    LaunchedEffect(attempt) {
        (server.sessions.authorized { server.api.calendarDevices(it) } as? ApiResult.Ok)?.let { data = it.value }
    }
    var modes by remember { mutableStateOf<Map<String, String>?>(null) }
    LaunchedEffect(attempt) {
        (server.sessions.authorized { server.api.connections(it) } as? ApiResult.Ok)?.let { modes = it.value.phoneActions }
    }
    var shared by remember { mutableStateOf<List<String>?>(null) }
    LaunchedEffect(attempt) {
        (server.sessions.authorized { server.api.phoneData(it) } as? ApiResult.Ok)?.let { shared = it.value.shared }
    }
    val shown = data?.takeIf { it.available } ?: return

    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var denied by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf<StringResource?>(null) }
    var removing by remember { mutableStateOf<CalendarDevice?>(null) }
    fun change(done: () -> Unit, call: suspend (String) -> ApiResult<Unit>) {
        busy = true
        failed = null
        scope.launch {
            when (server.sessions.authorized(call)) {
                is ApiResult.Ok -> done()
                is ApiResult.NetworkError -> failed = Res.string.phonebook_offline
                is ApiResult.Failure -> failed = Res.string.connect_change_failed
            }
            busy = false
            attempt++
        }
    }
    val answered: () -> Unit = {
        allowed = platform.allowed()
        denied = !allowed
        val device = shown.deviceId
        if (allowed && device != null) change(onConnected) { server.api.enableCalendar(it, device) }
    }
    val ask = platform.rememberAsk(answered)

    val side = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)
    Column(Modifier.fillMaxWidth().padding(vertical = PickleTheme.spacing.sm), Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        if (header) SectionTitle(stringResource(Res.string.phone_calendar_title))
        if (!shown.connected) {
            Text(stringResource(Res.string.phone_calendar_notice), side, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            PickleButton(stringResource(Res.string.phone_calendar_connect), { if (platform.allowed()) answered() else ask() }, side, ButtonKind.Outline, enabled = !busy)
        }
        for (device in shown.devices) {
            val name = if (device.id == shown.deviceId) stringResource(Res.string.phonebook_this_device) else device.model ?: stringResource(Res.string.phonebook_device)
            ListRow(name, trailing = { PickleButton(stringResource(Res.string.phonebook_disconnect), { removing = device }, kind = ButtonKind.TextDanger, enabled = !busy) })
        }
        shared?.takeIf { shown.connected }?.let {
            PeerShareRow(if ("calendar" in it) "by_level" else "never", !busy, side) { share ->
                change({}) { token -> server.api.setPhoneShare(token, "calendar", share) }
            }
        }
        // 휴대폰 일정에는 초대 응답이 없다.
        modes?.takeIf { header && shown.connected }?.let {
            ActionModeRows(it, CALENDAR_ACTIONS.filter { (action, _) -> action != "inviteReply" }, !busy, side) { action, mode ->
                change({}) { token -> server.api.setPhoneActionMode(token, action, mode) }
            }
        }
        if (denied || (shown.connected && !allowed)) {
            ErrorBox(stringResource(Res.string.phonebook_denied), side)
            PickleButton(stringResource(Res.string.phonebook_open_settings), { platform.openSettings() }, side, ButtonKind.Outline)
        }
        failed?.let { ErrorBox(stringResource(it), side) }
    }
    removing?.let { device ->
        PickleConfirmDialog(
            title = stringResource(Res.string.phone_calendar_disconnect_title),
            message = stringResource(Res.string.phone_calendar_disconnect_message),
            confirm = stringResource(Res.string.phonebook_disconnect),
            dismiss = stringResource(Res.string.cancel),
            danger = true,
            onDismiss = { removing = null },
            onConfirm = {
                removing = null
                change({}) { server.api.disableCalendar(it, device.id) }
            },
        )
    }
}

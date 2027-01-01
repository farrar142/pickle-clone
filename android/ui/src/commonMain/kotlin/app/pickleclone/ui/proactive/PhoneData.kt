package app.pickleclone.ui.proactive

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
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
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.PHONE_ALARM
import app.pickleclone.protocol.PHONE_KINDS
import app.pickleclone.protocol.PHONE_LOCATION
import app.pickleclone.protocol.PHONE_LOCATION_BACKGROUND
import app.pickleclone.protocol.PHONE_MUSIC
import app.pickleclone.protocol.PHONE_PHOTO_KIND
import app.pickleclone.protocol.PHONE_REMINDERS
import app.pickleclone.protocol.PHONE_SCREEN_TIME
import app.pickleclone.protocol.PHONE_STEPS
import app.pickleclone.protocol.PhoneAppTime
import app.pickleclone.protocol.PhoneDataStore
import app.pickleclone.protocol.PhoneDataView
import app.pickleclone.protocol.disablePhoneData
import app.pickleclone.protocol.enablePhoneData
import app.pickleclone.protocol.phoneData
import app.pickleclone.protocol.setPhoneShare
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.connect_change_failed
import app.pickleclone.ui.resources.phone_data_allow
import app.pickleclone.ui.resources.phone_data_allow_title
import app.pickleclone.ui.resources.phone_data_notice
import app.pickleclone.ui.resources.phone_data_notice_alarm
import app.pickleclone.ui.resources.phone_data_notice_location
import app.pickleclone.ui.resources.phone_data_notice_location_background
import app.pickleclone.ui.resources.phone_data_title
import app.pickleclone.ui.resources.phone_data_unsupported
import app.pickleclone.ui.resources.phone_kind_alarm
import app.pickleclone.ui.resources.phone_kind_location
import app.pickleclone.ui.resources.phone_kind_location_background
import app.pickleclone.ui.resources.phone_kind_music
import app.pickleclone.ui.resources.phone_kind_photos
import app.pickleclone.ui.resources.phone_kind_reminders
import app.pickleclone.ui.resources.phone_kind_screen_time
import app.pickleclone.ui.resources.phone_kind_steps
import app.pickleclone.ui.resources.phonebook_denied
import app.pickleclone.ui.resources.phonebook_device
import app.pickleclone.ui.resources.phonebook_disconnect
import app.pickleclone.ui.resources.phonebook_offline
import app.pickleclone.ui.resources.phonebook_open_settings
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource

/** 휴대폰의 데이터·알람과 OS 허용 창. */
interface PhoneDataPlatform : PhoneDataStore {
    /** 그 종류의 권한을 묻는 함수를 돌려준다. 답이 오면(허락이든 거절이든) [onAnswer]. 물을 것이 없으면 바로 부른다. */
    @Composable
    fun rememberAsk(onAnswer: (String) -> Unit): (String) -> Unit

    fun openSettings()
}

class PhoneDataUi(val platform: PhoneDataPlatform, val appTime: PhoneAppTime)

val LocalPhoneData = staticCompositionLocalOf<PhoneDataUi?> { null }

private fun kindName(kind: String): StringResource = when (kind) {
    PHONE_ALARM -> Res.string.phone_kind_alarm
    PHONE_REMINDERS -> Res.string.phone_kind_reminders
    PHONE_PHOTO_KIND -> Res.string.phone_kind_photos
    PHONE_MUSIC -> Res.string.phone_kind_music
    PHONE_STEPS -> Res.string.phone_kind_steps
    PHONE_LOCATION -> Res.string.phone_kind_location
    PHONE_LOCATION_BACKGROUND -> Res.string.phone_kind_location_background
    else -> Res.string.phone_kind_screen_time
}

/** 「연결된 앱 및 서비스」의 휴대폰 데이터. 서버에 없으면(옛 서버) 그리지 않는다. */
@Composable
fun PhoneDataSection() {
    val server = LocalProactive.current.server ?: return
    val ui = LocalPhoneData.current ?: return
    val platform = ui.platform
    var attempt by remember { mutableIntStateOf(0) }
    var data by remember { mutableStateOf<PhoneDataView?>(null) }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { attempt++ }
    LaunchedEffect(attempt) {
        (server.sessions.authorized { server.api.phoneData(it) } as? ApiResult.Ok)?.let { data = it.value }
    }
    val shown = data ?: return
    val device = shown.deviceId ?: return

    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var asking by remember { mutableStateOf<String?>(null) }
    // 거절한 종류. 안내는 누른 줄 아래에 둔다.
    var denied by remember { mutableStateOf<String?>(null) }
    var failed by remember { mutableStateOf<StringResource?>(null) }
    fun change(done: suspend () -> Unit = {}, call: suspend (String) -> ApiResult<Unit>) {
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
    val ask = platform.rememberAsk { kind ->
        // 사용 시간은 OS 권한이 없어도 피클 사용 시간을 잰다.
        val allowed = platform.allowed(kind)
        denied = kind.takeIf { !allowed }
        if (allowed) change({ ui.turnedOn(kind) }) { server.api.enablePhoneData(it, device, kind) }
    }

    val side = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)
    val mine = shown.devices.firstOrNull { it.id == device }?.kinds.orEmpty()
    Column(Modifier.fillMaxWidth().padding(vertical = PickleTheme.spacing.sm), Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        SectionTitle(stringResource(Res.string.phone_data_title))
        val located = PHONE_LOCATION in mine && PHONE_LOCATION in platform.enabled
        // 백그라운드 위치는 위치를 켠 뒤에 따로 켠다.
        for (kind in PHONE_KINDS.filter { platform.supports(it) && (it != PHONE_LOCATION_BACKGROUND || located) }) {
            val on = kind in mine && kind in platform.enabled
            ListRow(stringResource(kindName(kind)), trailing = {
                if (on) {
                    PickleButton(stringResource(Res.string.phonebook_disconnect), {
                        // 서버에 닿지 않아도 이 휴대폰은 바로 읽지 않는다.
                        val gone = if (kind == PHONE_LOCATION) setOf(kind, PHONE_LOCATION_BACKGROUND) else setOf(kind)
                        platform.enabled = platform.enabled - gone
                        if (PHONE_LOCATION_BACKGROUND in gone) platform.watchLocation(false)
                        if (kind == PHONE_SCREEN_TIME) ui.appTime.clear()
                        change { server.api.disablePhoneData(it, device, kind) }
                    }, kind = ButtonKind.TextDanger, enabled = !busy)
                } else {
                    PickleButton(stringResource(Res.string.phone_data_allow), { asking = kind }, kind = ButtonKind.Text, enabled = !busy)
                }
            })
            if (denied == kind) {
                ErrorBox(stringResource(Res.string.phonebook_denied), side)
                PickleButton(stringResource(Res.string.phonebook_open_settings), { platform.openSettings() }, side, ButtonKind.Outline)
            }
            // 위치를 말하는 범위는 공개 범위와 말하지 않는 것이 정한다.
            if (on && kind != PHONE_ALARM && kind != PHONE_LOCATION && kind != PHONE_LOCATION_BACKGROUND) {
                PeerShareRow(if (kind in shown.shared) "by_level" else "never", !busy, side) { share ->
                    change { server.api.setPhoneShare(it, kind, share) }
                }
            }
        }
        // 다른 휴대폰에서 켠 것은 여기서 끄기만 한다.
        for (other in shown.devices.filter { it.id != device }) {
            val model = other.model ?: stringResource(Res.string.phonebook_device)
            for (kind in other.kinds) {
                ListRow("$model · ${stringResource(kindName(kind))}", trailing = {
                    PickleButton(stringResource(Res.string.phonebook_disconnect), { change { server.api.disablePhoneData(it, other.id, kind) } }, kind = ButtonKind.TextDanger, enabled = !busy)
                })
            }
        }
        failed?.let { ErrorBox(stringResource(it), side) }
    }
    asking?.let { kind ->
        ConsentDialog(kind, { asking = null }) {
            asking = null
            ask(kind)
        }
    }
}

private suspend fun PhoneDataUi.turnedOn(kind: String) {
    platform.enabled = platform.enabled + kind
    if (kind == PHONE_SCREEN_TIME) appTime.enable()
    platform.started(kind)
    if (kind == PHONE_LOCATION_BACKGROUND) platform.watchLocation(true)
}

@Composable
private fun ConsentDialog(kind: String, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    PickleConfirmDialog(
        title = stringResource(Res.string.phone_data_allow_title, stringResource(kindName(kind))),
        message = stringResource(
            when (kind) {
                PHONE_ALARM -> Res.string.phone_data_notice_alarm
                PHONE_LOCATION -> Res.string.phone_data_notice_location
                PHONE_LOCATION_BACKGROUND -> Res.string.phone_data_notice_location_background
                else -> Res.string.phone_data_notice
            },
        ),
        confirm = stringResource(Res.string.phone_data_allow),
        dismiss = stringResource(Res.string.cancel),
        danger = false,
        onDismiss = onDismiss,
        onConfirm = onConfirm,
    )
}

/** 대화의 허용 카드에서 연 한 종류: 동의와 OS 허용 창을 거쳐 켜면 닫는다. */
@Composable
internal fun PhoneAccessRequest(kind: String, onDone: () -> Unit) {
    val server = LocalProactive.current.server ?: return
    val ui = LocalPhoneData.current
    // 이 휴대폰에 없는 것은 켤 수 없다.
    if (ui == null || !ui.platform.supports(kind)) {
        PickleConfirmDialog(stringResource(Res.string.phone_data_unsupported), confirm = null, onConfirm = {}, onDismiss = onDone)
        return
    }
    val scope = rememberCoroutineScope()
    var asked by remember(kind) { mutableStateOf(false) }
    var denied by remember(kind) { mutableStateOf(false) }
    var failed by remember(kind) { mutableStateOf<StringResource?>(null) }
    val ask = ui.platform.rememberAsk { answered ->
        if (!ui.platform.allowed(answered)) {
            denied = true
        } else {
            scope.launch {
                var result: ApiResult<Unit>? = null
                val device = server.sessions.authorized { server.api.phoneData(it) }
                if (device is ApiResult.Ok) device.value.deviceId?.let { id -> result = server.sessions.authorized { server.api.enablePhoneData(it, id, answered) } }
                if (result is ApiResult.Ok) {
                    ui.turnedOn(answered)
                    onDone()
                } else {
                    failed = if (device is ApiResult.NetworkError || result is ApiResult.NetworkError) Res.string.phonebook_offline else Res.string.connect_change_failed
                }
            }
        }
    }
    val problem = failed
    when {
        denied -> PickleConfirmDialog(
            title = stringResource(Res.string.phonebook_denied),
            confirm = stringResource(Res.string.phonebook_open_settings),
            dismiss = stringResource(Res.string.cancel),
            onDismiss = onDone,
            onConfirm = {
                ui.platform.openSettings()
                onDone()
            },
        )
        problem != null -> PickleConfirmDialog(stringResource(problem), confirm = null, onConfirm = {}, onDismiss = onDone)
        !asked -> ConsentDialog(kind, onDone) {
            asked = true
            ask(kind)
        }
    }
}

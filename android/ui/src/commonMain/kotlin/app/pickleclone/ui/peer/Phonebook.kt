package app.pickleclone.ui.peer

import app.pickleclone.ui.call.VerifyHint
import app.pickleclone.ui.call.rememberPhoneIdentity
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.resources.ask_call
import app.pickleclone.ui.resources.ask_call_message
import app.pickleclone.ui.resources.phonebook_disconnect_message_linked
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.setPhonebookPeerShare
import app.pickleclone.ui.proactive.PeerShareRow
import app.pickleclone.ui.resources.peer_share_hint_apps
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.Phonebook
import app.pickleclone.protocol.PhonebookAccess
import app.pickleclone.protocol.PhonebookEntry
import app.pickleclone.protocol.PhonebookNumber
import app.pickleclone.protocol.PhonebookService
import app.pickleclone.protocol.PhonebookSource
import app.pickleclone.protocol.PhonebookSync
import app.pickleclone.protocol.SyncedDevice
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.error_save_failed
import app.pickleclone.ui.resources.phonebook_add
import app.pickleclone.ui.resources.phonebook_agree
import app.pickleclone.ui.resources.phonebook_alias
import app.pickleclone.ui.resources.phonebook_capped
import app.pickleclone.ui.resources.phonebook_delete
import app.pickleclone.ui.resources.phonebook_delete_message
import app.pickleclone.ui.resources.phonebook_delete_title
import app.pickleclone.ui.resources.phonebook_denied
import app.pickleclone.ui.resources.phonebook_device
import app.pickleclone.ui.resources.phonebook_device_count
import org.jetbrains.compose.resources.pluralStringResource
import app.pickleclone.ui.resources.phonebook_disconnect
import app.pickleclone.ui.resources.phonebook_disconnect_message
import app.pickleclone.ui.resources.phonebook_disconnect_title
import app.pickleclone.ui.resources.phonebook_edit
import app.pickleclone.ui.resources.phonebook_edit_on_phone
import app.pickleclone.ui.resources.phonebook_failed
import app.pickleclone.ui.resources.phonebook_home
import app.pickleclone.ui.resources.phonebook_limited
import app.pickleclone.ui.resources.phonebook_loading
import app.pickleclone.ui.resources.phonebook_mobile
import app.pickleclone.ui.resources.phonebook_more
import app.pickleclone.ui.resources.phonebook_name
import app.pickleclone.ui.resources.phonebook_notice
import app.pickleclone.ui.resources.phonebook_number
import app.pickleclone.ui.resources.phonebook_off
import app.pickleclone.ui.resources.phonebook_off_label
import app.pickleclone.ui.resources.phonebook_offline
import app.pickleclone.ui.resources.phonebook_open_settings
import app.pickleclone.ui.resources.phonebook_read
import app.pickleclone.ui.resources.phonebook_read_label
import app.pickleclone.ui.resources.phonebook_reload
import app.pickleclone.ui.resources.phonebook_save
import app.pickleclone.ui.resources.phonebook_store
import app.pickleclone.ui.resources.phonebook_store_label
import app.pickleclone.ui.resources.phonebook_this_device
import app.pickleclone.ui.resources.phonebook_use
import app.pickleclone.ui.resources.phonebook_use_label
import app.pickleclone.ui.resources.phonebook_use_linked
import app.pickleclone.ui.resources.phonebook_work
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource

/** 주소록과 권한 창. 권한 창은 화면에서 띄워야 한다. */
interface PhonebookPlatform : PhonebookSource {
    /** 권한을 묻는 함수를 돌려준다. 답이 오면(허락이든 거절이든) [onAnswer]. */
    @Composable
    fun rememberAsk(onAnswer: () -> Unit): () -> Unit

    fun openSettings()
}

/** 번호 연락처 화면들이 쓰는 것(명세 15 §6). */
class PhonebookUi(val service: PhonebookService, val platform: PhonebookPlatform) {
    val sync = PhonebookSync(service, platform)
}

/** 화면을 열 때와 앱으로 돌아올 때 권한을 다시 보고 목록을 받는다. 서버가 켜지 않았으면 값이 없다. */
@Composable
internal fun rememberPhonebook(ui: PhonebookUi): Loader<Phonebook> {
    val book = rememberLoad<Phonebook>(Unit) { ui.sync.refresh() }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { book.reload() }
    return book
}

@Composable
private fun Body(content: @Composable () -> Unit) {
    Column(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(vertical = PickleTheme.spacing.lg), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
        content()
    }
}

private val side: Modifier
    @Composable get() = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)

/** 연결 화면: 동의·다시 불러오기·기기별 끊기. */
@Composable
internal fun PhonebookPage(ui: PhonebookUi, book: Loader<Phonebook>) {
    LoadContent(book, Res.string.phonebook_failed) { value ->
        val scope = rememberCoroutineScope()
        var busy by remember { mutableStateOf(false) }
        var message by remember { mutableStateOf<StringResource?>(null) }
        var denied by remember { mutableStateOf(false) }
        var removing by remember { mutableStateOf<SyncedDevice?>(null) }
        val upload: () -> Unit = {
            busy = true
            message = null
            scope.launch {
                message = when (val r = ui.sync.upload()) {
                    is ApiResult.Ok -> Res.string.phonebook_capped.takeIf { r.value }
                    else -> Res.string.phonebook_failed
                }
                busy = false
                book.reload()
            }
        }
        val answered: () -> Unit = {
            denied = ui.platform.access() == PhonebookAccess.None
            if (!denied) upload()
        }
        val ask = ui.platform.rememberAsk(answered)
        val start = { if (ui.platform.access() == PhonebookAccess.None) ask() else answered() }
        val connected = value.thisDevice != null
        // 번호 인증을 켠 서버는 끊을 때 자동으로 추가한 연락처도 지운다(명세 17 §6).
        val identity = rememberPhoneIdentity(LocalProactive.current.server) == true
        Body {
            VerifyHint()
            if (!connected) {
                ListRow(stringResource(Res.string.phonebook_read_label), detail = stringResource(Res.string.phonebook_read))
                ListRow(stringResource(Res.string.phonebook_store_label), detail = stringResource(Res.string.phonebook_store))
                ListRow(stringResource(Res.string.phonebook_use_label), detail = stringResource(if (identity) Res.string.phonebook_use_linked else Res.string.phonebook_use))
                ListRow(stringResource(Res.string.phonebook_off_label), detail = stringResource(Res.string.phonebook_off))
                Text(stringResource(Res.string.phonebook_notice), side, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                PickleButton(
                    stringResource(if (busy) Res.string.phonebook_loading else Res.string.phonebook_agree),
                    {
                        ui.sync.consent(value.account)
                        start()
                    },
                    side,
                    enabled = !busy,
                )
            } else {
                PickleButton(stringResource(if (busy) Res.string.phonebook_loading else Res.string.phonebook_reload), { start() }, side, ButtonKind.Outline, enabled = !busy)
                if (ui.platform.access() == PhonebookAccess.Limited) {
                    Text(stringResource(Res.string.phonebook_limited), side, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    PickleButton(stringResource(Res.string.phonebook_open_settings), { ui.platform.openSettings() }, kind = ButtonKind.Text)
                }
            }
            if (denied) {
                ErrorBox(stringResource(Res.string.phonebook_denied), side)
                PickleButton(stringResource(Res.string.phonebook_open_settings), { ui.platform.openSettings() }, side, ButtonKind.Outline)
            }
            message?.let { ErrorBox(stringResource(it), side) }
            val share = value.peerShare
            val server = LocalProactive.current.server
            if (share != null && server != null && (value.devices.isNotEmpty() || value.items.isNotEmpty())) {
                PeerShareRow(share, !busy, side, Res.string.peer_share_hint_apps) { next ->
                    busy = true
                    message = null
                    scope.launch {
                        val r = server.sessions.authorized { server.api.setPhonebookPeerShare(it, next) }
                        if (r !is ApiResult.Ok) message = Res.string.phonebook_failed
                        busy = false
                        book.reload()
                    }
                }
            }
            value.devices.forEach { device ->
                val name = if (device.current) stringResource(Res.string.phonebook_this_device) else device.model ?: stringResource(Res.string.phonebook_device)
                ListRow(
                    name,
                    detail = pluralStringResource(Res.plurals.phonebook_device_count, device.count.toInt(), device.count),
                    trailing = { PickleButton(stringResource(Res.string.phonebook_disconnect), { removing = device }, kind = ButtonKind.TextDanger) },
                )
            }
        }
        removing?.let { device ->
            PickleConfirmDialog(
                title = stringResource(Res.string.phonebook_disconnect_title),
                message = stringResource(if (identity) Res.string.phonebook_disconnect_message_linked else Res.string.phonebook_disconnect_message),
                confirm = stringResource(Res.string.phonebook_disconnect),
                dismiss = stringResource(Res.string.cancel),
                danger = true,
                onDismiss = { removing = null },
                onConfirm = {
                    removing = null
                    scope.launch {
                        message = when (ui.sync.disconnect(device)) {
                            is ApiResult.Ok -> null
                            is ApiResult.NetworkError -> Res.string.phonebook_offline
                            is ApiResult.Failure -> Res.string.error_save_failed
                        }
                        book.reload()
                    }
                },
            )
        }
    }
}

/** 「전화번호」 묶음. 연락처 목록 아래에 둔다. */
@Composable
internal fun PhonebookRow(entry: PhonebookEntry, onClick: () -> Unit) {
    val first = entry.numbers.firstOrNull()?.number
    val more = entry.numbers.size - 1
    ListRow(entry.alias ?: entry.name, detail = if (first != null && more > 0) stringResource(Res.string.phonebook_more, first, more) else first, onClick = onClick)
}

internal fun numberLabel(number: PhonebookNumber): StringResource = when (number.label) {
    "work" -> Res.string.phonebook_work
    "home" -> Res.string.phonebook_home
    else -> Res.string.phonebook_mobile
}

/** 「전화번호로 추가」와 직접 추가한 사람 고치기. */
@Composable
internal fun PhonebookForm(ui: PhonebookUi, entry: PhonebookEntry?, onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    var name by rememberSaveable { mutableStateOf(entry?.name.orEmpty()) }
    var number by rememberSaveable { mutableStateOf(entry?.numbers?.firstOrNull()?.number.orEmpty()) }
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf<String?>(null) }
    val fallback = stringResource(Res.string.error_save_failed)
    Body {
        PickleField(name, { name = it.take(120) }, stringResource(Res.string.phonebook_name), side)
        PickleField(number, { number = it.take(40) }, stringResource(Res.string.phonebook_number), side, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone))
        failed?.let { ErrorBox(it, side) }
        PickleButton(
            stringResource(if (entry == null) Res.string.phonebook_add else Res.string.phonebook_save),
            {
                busy = true
                scope.launch {
                    val r = if (entry == null) {
                        ui.service.create(name.trim(), number.trim())
                    } else {
                        // 번호를 안 고쳤으면 둔다(종류와 나머지 번호가 남는다).
                        val changed = number.trim() != entry.numbers.firstOrNull()?.number
                        ui.service.update(entry.id, name.trim(), if (changed) listOf(PhonebookNumber(number.trim())) + entry.numbers.drop(1) else null)
                    }
                    busy = false
                    if (r is ApiResult.Ok) onDone() else failed = (r as? ApiResult.Failure)?.error?.message?.takeIf { it.isNotBlank() } ?: fallback
                }
            },
            side,
            enabled = !busy && name.isNotBlank() && number.any(Char::isDigit),
        )
    }
}

/** 한 사람: 번호, 고치기(직접 추가한 사람), 삭제. */
@Composable
internal fun PhonebookPerson(ui: PhonebookUi, id: String, onEdit: (PhonebookEntry) -> Unit, onDeleted: () -> Unit) {
    val found = rememberLoad(id) { ui.service.entries(listOf(id)) }
    LoadContent(found, Res.string.phonebook_failed) { items ->
        val entry = items.firstOrNull() ?: return@LoadContent
        val scope = rememberCoroutineScope()
        var confirming by remember { mutableStateOf(false) }
        var failed by remember { mutableStateOf<StringResource?>(null) }
        Body {
            SectionTitle(entry.name)
            entry.alias?.let { Text(stringResource(Res.string.phonebook_alias, it), side) }
            entry.numbers.forEach { ListRow(it.number, detail = stringResource(numberLabel(it))) }
            LocalAskPickle.current?.let { ask ->
                val message = stringResource(Res.string.ask_call_message, entry.name)
                PickleButton(stringResource(Res.string.ask_call), { ask.send(message) }, side.fillMaxWidth(), ButtonKind.Outline)
            }
            if (entry.manual) {
                PickleButton(stringResource(Res.string.phonebook_edit), { onEdit(entry) }, side, ButtonKind.Outline)
            } else {
                Text(stringResource(Res.string.phonebook_edit_on_phone), side, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            failed?.let { ErrorBox(stringResource(it), side) }
            PickleButton(stringResource(Res.string.phonebook_delete), { confirming = true }, side, ButtonKind.TextDanger)
        }
        if (confirming) {
            PickleConfirmDialog(
                title = stringResource(Res.string.phonebook_delete_title),
                message = stringResource(Res.string.phonebook_delete_message),
                confirm = stringResource(Res.string.phonebook_delete),
                dismiss = stringResource(Res.string.cancel),
                danger = true,
                onDismiss = { confirming = false },
                onConfirm = {
                    confirming = false
                    scope.launch {
                        when (ui.service.delete(entry.id)) {
                            is ApiResult.Ok -> onDeleted()
                            is ApiResult.NetworkError -> failed = Res.string.phonebook_offline
                            is ApiResult.Failure -> failed = Res.string.error_save_failed
                        }
                    }
                },
            )
        }
    }
}

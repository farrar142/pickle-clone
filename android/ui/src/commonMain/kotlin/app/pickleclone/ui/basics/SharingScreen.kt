package app.pickleclone.ui.basics

import app.pickleclone.ui.saveFailure
import app.pickleclone.ui.resources.sharing_group_empty
import app.pickleclone.ui.call.rememberPhoneIdentity
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.resources.sharing_default_phonebook
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.SwitchRow
import app.pickleclone.ui.resources.sharing_find
import app.pickleclone.ui.resources.sharing_suggest_me
import app.pickleclone.ui.resources.sharing_birthday
import app.pickleclone.ui.resources.sharing_needs_birth
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.Contacts
import app.pickleclone.ui.peer.CONTACT_LEVELS
import app.pickleclone.ui.peer.ContactsUi
import app.pickleclone.ui.peer.LevelRow
import app.pickleclone.ui.peer.LoadContent
import app.pickleclone.ui.peer.LocalContacts
import app.pickleclone.ui.peer.levelLabel
import app.pickleclone.ui.peer.rememberLoad
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.confirm
import app.pickleclone.ui.resources.contacts_failed
import app.pickleclone.ui.resources.error_save_failed
import app.pickleclone.ui.resources.sharing_default_invite
import app.pickleclone.ui.resources.sharing_defaults
import app.pickleclone.ui.resources.sharing_group
import app.pickleclone.ui.resources.level_stranger_detail
import app.pickleclone.ui.resources.sharing_add
import app.pickleclone.ui.resources.sharing_add_title
import app.pickleclone.ui.resources.sharing_limits
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import app.pickleclone.ui.resources.sharing_wider
import org.jetbrains.compose.resources.pluralStringResource
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource

private fun rank(level: String): Int = CONTACT_LEVELS.indexOfFirst { it.first == level }

/** 정보 공개 범위 설정(명세 16 §8). */
@Composable
internal fun SharingScreen() {
    val ui = LocalContacts.current ?: return
    val loader = rememberLoad<Contacts>(Unit) { ui.service.contacts() }
    LoadContent(loader, Res.string.contacts_failed) { SharingList(ui, it, loader.reload) }
}

@Composable
private fun SharingList(ui: ContactsUi, list: Contacts, reload: () -> Unit) {
    val defaults = rememberLoad(Unit) { ui.service.sharingDefaults() }
    val scope = rememberCoroutineScope()
    // 「추가하기」를 누른 단계. null 이면 목록을 보인다.
    var adding by remember { mutableStateOf<String?>(null) }
    var picked by remember { mutableStateOf(emptySet<String>()) }
    var widening by remember { mutableStateOf<String?>(null) }
    var choosingDefault by remember { mutableStateOf(false) }
    var choosingPhonebook by remember { mutableStateOf(false) }
    // 번호 인증을 켠 서버만 「주소록에서 온 사람」의 기본값이 쓰인다(명세 17 §7).
    val identity = rememberPhoneIdentity(LocalProactive.current.server) == true
    var failed by remember { mutableStateOf<StringResource?>(null) }
    var busy by remember { mutableStateOf(false) }
    val wide = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)

    fun save(call: suspend () -> ApiResult<*>, done: () -> Unit) {
        if (busy) return
        busy = true
        scope.launch {
            val r = call()
            failed = if (r is ApiResult.Ok) null else saveFailure(r, Res.string.error_save_failed)
            if (r is ApiResult.Ok) done()
            busy = false
        }
    }
    fun move(level: String) {
        widening = null
        val ids = list.contacts.map { it.id }.filter { it in picked }
        save({ ui.service.move(ids, level) }) {
            adding = null
            picked = emptySet()
            reload()
        }
    }
    fun widerCount(level: String) = list.contacts.count { it.id in picked && rank(it.level) < rank(level) }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        failed?.let { ListRow(stringResource(it)) }
        val target = adding
        if (target != null) {
            val others = list.contacts.filter { it.level != target }
            SectionTitle(stringResource(Res.string.sharing_add_title, stringResource(levelLabel(target))))
            PickleButton(
                stringResource(Res.string.sharing_add),
                { if (widerCount(target) > 0) widening = target else move(target) },
                wide,
                enabled = picked.isNotEmpty() && !busy,
            )
            PickleButton(stringResource(Res.string.cancel), { adding = null; picked = emptySet() }, wide, ButtonKind.Text)
            val imported = others.filter { it.fromPhonebook }.map { it.id }.toSet()
            if (imported.isNotEmpty()) {
                val on = picked.containsAll(imported)
                ListRow(
                    stringResource(Res.string.sharing_default_phonebook),
                    Modifier.toggleable(on, role = Role.Checkbox) { picked = if (on) picked - imported else picked + imported },
                    leading = { Checkbox(checked = on, onCheckedChange = null) },
                )
            }
            for (c in others) {
                val on = c.id in picked
                ListRow(
                    c.shownName,
                    Modifier.toggleable(on, role = Role.Checkbox) { picked = if (on) picked - c.id else picked + c.id },
                    detail = stringResource(levelLabel(c.level)),
                    leading = { Checkbox(checked = on, onCheckedChange = null) },
                )
            }
            if (others.isEmpty()) ListRow(stringResource(Res.string.sharing_group_empty), enabled = false)
        } else {
            for ((level, label) in CONTACT_LEVELS) {
                val members = list.contacts.filter { it.level == level }
                SectionTitle(stringResource(Res.string.sharing_group, stringResource(label), members.size))
                if (members.isEmpty()) ListRow(stringResource(Res.string.sharing_group_empty), enabled = false)
                for (c in members) ListRow(c.shownName, detail = if (level == "stranger") stringResource(Res.string.level_stranger_detail) else null)
                if (members.size < list.contacts.size) {
                    PickleButton(stringResource(Res.string.sharing_add), { picked = emptySet(); adding = level }, wide, ButtonKind.Text)
                }
            }
            Text(
                stringResource(Res.string.sharing_limits),
                wide.padding(vertical = PickleTheme.spacing.sm),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        defaults.value?.takeIf { adding == null }?.let { now ->
            SectionTitle(stringResource(Res.string.sharing_defaults))
            ListRow(
                stringResource(Res.string.sharing_default_invite),
                detail = stringResource(levelLabel(now.invite)),
                onClick = { choosingDefault = true },
            )
            val phonebook = now.phonebook
            if (identity && phonebook != null) {
                ListRow(
                    stringResource(Res.string.sharing_default_phonebook),
                    detail = stringResource(levelLabel(phonebook)),
                    onClick = { choosingPhonebook = true },
                )
            }
            if (now.suggestMe != null || now.birthdayVisible != null || now.needsBirthDate) {
                SectionTitle(stringResource(Res.string.sharing_find))
                if (now.needsBirthDate) ListRow(stringResource(Res.string.sharing_needs_birth), enabled = false)
                now.suggestMe?.let { on ->
                    SwitchRow(stringResource(Res.string.sharing_suggest_me), on, { value -> save({ ui.service.setSuggestMe(value) }) { defaults.reload() } })
                }
                now.birthdayVisible?.let { on ->
                    SwitchRow(stringResource(Res.string.sharing_birthday), on, { value -> save({ ui.service.setBirthdayVisible(value) }) { defaults.reload() } })
                }
            }
        }
    }

    widening?.let { level ->
        PickleConfirmDialog(
            title = pluralStringResource(Res.plurals.sharing_wider, widerCount(level), widerCount(level)),
            confirm = stringResource(Res.string.confirm),
            onConfirm = { move(level) },
            onDismiss = { widening = null },
            dismiss = stringResource(Res.string.cancel),
        )
    }
    if (choosingDefault) {
        LevelDialog(stringResource(Res.string.sharing_default_invite), defaults.value?.invite, { choosingDefault = false }) { level ->
            choosingDefault = false
            save({ ui.service.setInviteLevel(level) }) { defaults.reload() }
        }
    }
    if (choosingPhonebook) {
        LevelDialog(stringResource(Res.string.sharing_default_phonebook), defaults.value?.phonebook, { choosingPhonebook = false }) { level ->
            choosingPhonebook = false
            save({ ui.service.setPhonebookLevel(level) }) { defaults.reload() }
        }
    }
}

@Composable
private fun LevelDialog(title: String, selected: String?, onDismiss: () -> Unit, onSelect: (String) -> Unit) {
    PickleConfirmDialog(title = title, confirm = null, onConfirm = {}, onDismiss = onDismiss) {
        Column(Modifier.selectableGroup()) {
            for ((level, _) in CONTACT_LEVELS) LevelRow(level, level == selected) { onSelect(level) }
        }
    }
}

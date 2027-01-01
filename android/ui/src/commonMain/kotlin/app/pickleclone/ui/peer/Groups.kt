package app.pickleclone.ui.peer

import app.pickleclone.ui.resources.save_unknown
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.EmptyView
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.Contact
import app.pickleclone.protocol.ContactGroup
import app.pickleclone.protocol.ContactTalks
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.contacts_failed
import app.pickleclone.ui.resources.group_all
import app.pickleclone.ui.resources.group_create
import app.pickleclone.ui.resources.group_delete
import app.pickleclone.ui.resources.group_delete_message
import app.pickleclone.ui.resources.group_delete_title
import app.pickleclone.ui.resources.group_edit
import app.pickleclone.ui.resources.group_gone
import app.pickleclone.ui.resources.group_members
import app.pickleclone.ui.resources.group_name
import app.pickleclone.ui.resources.group_save
import app.pickleclone.ui.resources.group_save_failed
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

internal const val GROUP_NAME_MAX = 20

/** 그룹 API. 서버 연결이 없는 조립이면 null. */
internal val ContactsUi.talks: ContactTalks? get() = service as? ContactTalks

/** 그룹 목록. 옛 서버(404)·읽는 중·읽지 못함이면 null. */
@Composable
internal fun rememberGroups(ui: ContactsUi): Loader<List<ContactGroup>>? = ui.talks?.let { talks -> rememberLoad(Unit) { talks.groups() } }

/** 연락처 탭 위의 그룹 줄. 고른 그룹을 다시 누르면 고치는 화면이다. */
@Composable
internal fun GroupBar(groups: List<ContactGroup>, selected: String?, onSelect: (String?) -> Unit, onEdit: (String) -> Unit, onCreate: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = PickleTheme.spacing.screenHorizontal),
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
    ) {
        if (groups.isNotEmpty()) FilterChip(selected == null, { onSelect(null) }, { Text(stringResource(Res.string.group_all)) })
        for (group in groups) {
            FilterChip(group.id == selected, { if (group.id == selected) onEdit(group.id) else onSelect(group.id) }, { Text(group.name) })
        }
        PickleButton(stringResource(Res.string.group_create), onCreate, kind = ButtonKind.Text)
        if (selected != null) PickleButton(stringResource(Res.string.group_edit), { onEdit(selected) }, kind = ButtonKind.Text)
    }
}

/** 여러 개를 고르는 한 줄. */
@Composable
internal fun CheckRow(title: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    ListRow(
        title,
        Modifier.toggleable(checked, role = Role.Checkbox, onValueChange = onChange),
        leading = { Checkbox(checked, onCheckedChange = null) },
    )
}

/** 그룹 만들기([id] 가 null)·이름 바꾸기·사람 넣고 빼기·지우기. */
@Composable
internal fun GroupPage(ui: ContactsUi, id: String?, onDone: () -> Unit) {
    val talks = ui.talks ?: return
    val loader = rememberLoad(id) { talks.groups() }
    val contacts = rememberLoad(Unit) { ui.service.contacts() }
    LoadContent(loader, Res.string.contacts_failed) { groups ->
        val group = groups.firstOrNull { it.id == id }
        LoadContent(contacts, Res.string.contacts_failed) { list ->
            if (id != null && group == null) {
                EmptyView(stringResource(Res.string.group_gone))
            } else {
                GroupForm(talks, group, list.contacts, onDone)
            }
        }
    }
}

@Composable
private fun GroupForm(talks: ContactTalks, group: ContactGroup?, contacts: List<Contact>, onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    // 만든 뒤 사람 넣기에 실패하면 다음 저장은 그 그룹에 한다.
    var groupId by rememberSaveable { mutableStateOf(group?.id) }
    var name by rememberSaveable { mutableStateOf(group?.name.orEmpty()) }
    var members by rememberSaveable { mutableStateOf(ArrayList(group?.contactIds.orEmpty())) }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var deleting by rememberSaveable { mutableStateOf(false) }
    val failed = stringResource(Res.string.group_save_failed)
    val unknown = stringResource(Res.string.save_unknown)
    fun refused(r: ApiResult<*>) = (r as? ApiResult.Failure)?.error?.message?.takeIf { it.isNotBlank() } ?: if (r is ApiResult.NetworkError) unknown else failed
    val side = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)
    Column(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(vertical = PickleTheme.spacing.md)) {
        PickleField(name, { name = it.take(GROUP_NAME_MAX) }, stringResource(Res.string.group_name), side)
        SectionTitle(stringResource(Res.string.group_members))
        for (c in contacts) {
            CheckRow(c.shownName, c.id in members) { on -> members = ArrayList(if (on) members + c.id else members - c.id) }
        }
        error?.let { ErrorBox(it, side) }
        PickleButton(
            stringResource(Res.string.group_save),
            {
                saving = true
                error = null
                scope.launch {
                    val id = groupId ?: when (val made = talks.createGroup(name.trim())) {
                        is ApiResult.Ok -> made.value.id.also { groupId = it }
                        else -> {
                            error = refused(made)
                            saving = false
                            return@launch
                        }
                    }
                    // 그 사이 지운 연락처는 뺀다(남의 것으로 보여 전체가 거절된다).
                    val r = talks.updateGroup(id, name.trim(), members.filter { m -> contacts.any { it.id == m } })
                    saving = false
                    if (r is ApiResult.Ok) onDone() else error = refused(r)
                }
            },
            side.fillMaxWidth(),
            enabled = !saving && name.isNotBlank(),
        )
        if (group != null) {
            PickleButton(stringResource(Res.string.group_delete), { deleting = true }, side, ButtonKind.TextDanger, enabled = !saving)
        }
    }
    if (deleting && group != null) {
        PickleConfirmDialog(
            title = stringResource(Res.string.group_delete_title, group.name),
            message = stringResource(Res.string.group_delete_message),
            confirm = stringResource(Res.string.group_delete),
            dismiss = stringResource(Res.string.cancel),
            danger = true,
            onDismiss = { deleting = false },
            onConfirm = {
                deleting = false
                scope.launch { if (talks.deleteGroup(group.id) is ApiResult.Ok) onDone() else error = failed }
            },
        )
    }
}

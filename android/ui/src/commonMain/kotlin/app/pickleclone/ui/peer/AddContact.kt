package app.pickleclone.ui.peer

import app.pickleclone.ui.saveFailure
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.KeyboardActions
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.ImeAction
import app.pickleclone.designsystem.BottomDock
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.InitialAvatar
import app.pickleclone.designsystem.OneLineText
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.QrDark
import app.pickleclone.designsystem.QrLight
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ContactLink
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.confirm
import app.pickleclone.ui.resources.connect_retry
import app.pickleclone.ui.resources.contact_add
import app.pickleclone.ui.resources.contact_add_failed
import app.pickleclone.ui.resources.contact_copy
import app.pickleclone.ui.resources.contact_id_failed
import app.pickleclone.ui.resources.contact_level
import app.pickleclone.ui.resources.group_section
import app.pickleclone.ui.resources.contact_lookup_failed
import app.pickleclone.ui.resources.contact_my_id
import app.pickleclone.ui.resources.contact_my_qr
import app.pickleclone.ui.resources.contact_not_found
import app.pickleclone.ui.resources.contact_person
import app.pickleclone.ui.resources.contact_pickle
import app.pickleclone.ui.resources.contact_rotate
import app.pickleclone.ui.resources.contact_rotate_title
import app.pickleclone.ui.resources.contact_rotate_warning
import app.pickleclone.ui.resources.contact_same_alias
import app.pickleclone.ui.resources.contact_scan
import app.pickleclone.ui.resources.contact_scan_unavailable
import app.pickleclone.ui.resources.contact_self
import app.pickleclone.ui.resources.contact_share_link
import app.pickleclone.ui.resources.contact_their_id
import app.pickleclone.ui.resources.error_save_failed
import app.pickleclone.ui.resources.invite_link_create
import app.pickleclone.ui.resources.phonebook_add
import app.pickleclone.ui.resources.phonebook_connect
import app.pickleclone.ui.resources.qr_unavailable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import app.pickleclone.ui.linkNotice
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

private val BARE_ID = Regex("[A-Za-z0-9_]{1,32}")

/** 「추가」: 내 ID·QR·링크와 상대 ID 넣기. */
@Composable
internal fun AddContact(
    ui: ContactsUi,
    onInvite: () -> Unit,
    onPhonebook: (() -> Unit)? = null,
    onNumber: (() -> Unit)? = null,
    onFound: (String) -> Unit,
) {
    val out = rememberShareOut()
    val scope = rememberCoroutineScope()
    val mine = rememberLoad<String>(Unit) { ui.service.myId() }
    var rotated by rememberSaveable { mutableStateOf<String?>(null) }
    var input by rememberSaveable { mutableStateOf("") }
    var confirming by rememberSaveable { mutableStateOf(false) }
    var error by remember { mutableStateOf<StringResource?>(null) }
    var blocked by remember { mutableStateOf<StringResource?>(null) }
    val submit = { input.trim().takeIf { it.isNotEmpty() }?.let(onFound) ?: Unit }
    val side = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)
    val wide = side.fillMaxWidth()
    Column(
        Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(vertical = PickleTheme.spacing.lg),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        val id = rotated ?: mine.value
        if (id != null) {
            val link = ContactLink.of(ui.serverBaseUrl, id)
            Row(wide, verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(stringResource(Res.string.contact_my_id), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    OneLineText(id, MaterialTheme.typography.titleLarge, MaterialTheme.colorScheme.onSurface)
                }
                PickleButton(stringResource(Res.string.contact_copy), { out.copy(id) }, kind = ButtonKind.Text)
            }
            QrImage(link, stringResource(Res.string.contact_my_qr))
            PickleButton(stringResource(Res.string.contact_share_link), { out.share(link) }, wide)
        } else if (mine.state is Load.Failed || mine.state is Load.Missing) {
            ErrorBox(stringResource(Res.string.contact_id_failed), side)
            PickleButton(stringResource(Res.string.connect_retry), mine.reload, kind = ButtonKind.Text)
        }
        PickleButton(
            stringResource(Res.string.contact_scan),
            {
                scope.launch {
                    error = null
                    blocked = null
                    val read = try {
                        ui.scanner.scan() ?: return@launch
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        blocked = (e as? QrScanBlocked)?.reason ?: Res.string.qr_unavailable
                        return@launch
                    }
                    val found = ContactLink.parse(read, ui.serverBaseUrl) ?: read.takeIf(BARE_ID::matches)
                    val other = ui.otherBuild?.takeIf { it.owns(read, ui.serverBaseUrl) }
                    when {
                        other != null -> error = other.linkNotice
                        found != null -> onFound(found)
                        else -> error = Res.string.contact_not_found
                    }
                }
            },
            wide,
            ButtonKind.Outline,
        )
        SectionTitle(stringResource(Res.string.contact_their_id))
        PickleField(
            input,
            { input = it },
            stringResource(Res.string.contact_their_id),
            side,
            showLabel = false,
            placeholder = stringResource(Res.string.contact_their_id),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { submit() }),
        )
        PickleButton(stringResource(Res.string.confirm), { submit() }, wide, enabled = input.isNotBlank())
        error?.let { ErrorBox(stringResource(it), side) }
        blocked?.let { ErrorBox(stringResource(Res.string.contact_scan_unavailable, stringResource(it)), side) }
        PickleButton(stringResource(Res.string.invite_link_create), onInvite, wide, ButtonKind.Outline)
        onPhonebook?.let { PickleButton(stringResource(Res.string.phonebook_connect), it, wide, ButtonKind.Outline) }
        onNumber?.let { PickleButton(stringResource(Res.string.phonebook_add), it, wide, ButtonKind.Outline) }
        if (id != null) PickleButton(stringResource(Res.string.contact_rotate), { confirming = true }, kind = ButtonKind.Text)
    }
    if (confirming) {
        PickleConfirmDialog(
            title = stringResource(Res.string.contact_rotate_title),
            message = stringResource(Res.string.contact_rotate_warning),
            confirm = stringResource(Res.string.contact_rotate),
            dismiss = stringResource(Res.string.cancel),
            danger = true,
            onDismiss = { confirming = false },
            onConfirm = {
                confirming = false
                scope.launch {
                    val r = ui.service.rotateId()
                    if (r is ApiResult.Ok) rotated = r.value
                    error = if (r is ApiResult.Ok) null else saveFailure(r, Res.string.error_save_failed)
                }
            },
        )
    }
}

/** 「추가 확인」. */
@Composable
internal fun ConfirmContact(ui: ContactsUi, contactId: String, onAdded: () -> Unit) {
    val scope = rememberCoroutineScope()
    val found = rememberLoad(contactId) { ui.service.lookup(contactId) }
    val contacts = rememberLoad(Unit) { ui.service.contacts() }
    var adding by remember { mutableStateOf(false) }
    // 공개 범위와 그룹을 함께 정한다(명세 16 §9). 그룹이 없는 옛 서버면 이름만 보인다.
    val groups = rememberGroups(ui)?.value
    var level by rememberSaveable { mutableStateOf("stranger") }
    var chosen by rememberSaveable { mutableStateOf(ArrayList<String>()) }
    var failed by remember { mutableStateOf(false) }
    // 400 `self_contact`: 내 ID 를 넣었다.
    val failedText = if ((found.state as? Load.Failed)?.status == 400) Res.string.contact_self else Res.string.contact_lookup_failed
    LoadContent(found, failedText, missing = Res.string.contact_not_found) { person ->
        Column(Modifier.fillMaxSize()) {
            Column(
                Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.xl),
                verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                InitialAvatar(person.ownerName, look = person.look)
                Named(Res.string.contact_pickle, person.pickleName, MaterialTheme.typography.titleLarge)
                Named(Res.string.contact_person, person.ownerName, MaterialTheme.typography.bodyLarge)
                // 같은 별명이 이미 있으면 ID 끝 4자로 가른다(명세 §7).
                if (contacts.value?.contacts.orEmpty().any { it.alias == person.pickleName || it.alias == person.ownerName }) {
                    ErrorBox(stringResource(Res.string.contact_same_alias, contactId.filter(Char::isLetterOrDigit).takeLast(4).uppercase()))
                }
                if (groups != null) {
                    SectionTitle(stringResource(Res.string.contact_level))
                    Column(Modifier.selectableGroup()) {
                        for ((each, _) in CONTACT_LEVELS) LevelRow(each, level == each) { level = each }
                    }
                    if (groups.isNotEmpty()) {
                        SectionTitle(stringResource(Res.string.group_section))
                        for (g in groups) {
                            CheckRow(g.name, g.id in chosen) { on -> chosen = ArrayList(if (on) chosen + g.id else chosen - g.id) }
                        }
                    }
                }
                if (failed) ErrorBox(stringResource(Res.string.contact_add_failed))
            }
            BottomDock {
                PickleButton(
                  stringResource(Res.string.contact_add),
                  {
                      adding = true
                      failed = false
                      scope.launch {
                          val talks = ui.talks
                          val r = if (talks != null && groups != null) {
                              talks.addContact(contactId, level, chosen.filter { id -> groups.any { it.id == id } })
                          } else {
                              ui.service.add(contactId)
                          }
                          if (r is ApiResult.Ok) onAdded() else failed = true
                          adding = false
                      }
                  },
                  Modifier.fillMaxWidth(),
                  enabled = !adding,
                )
            }
        }
    }
}

@Composable
private fun Named(label: StringResource, name: String, style: TextStyle) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(stringResource(label), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(name, style = style, color = MaterialTheme.colorScheme.onSurface)
    }
}

/** 테마와 무관하게 흰 바탕에 검은 점이다(읽히려면). */
@Composable
internal fun QrImage(value: String, label: String) {
    val cells = remember(value) { qrCells(value) } ?: return
    Canvas(Modifier.size(PickleTheme.sizes.qr).semantics { contentDescription = label }) {
        val cell = size.width / cells.size
        drawRect(QrLight)
        for (x in cells.indices) {
            for (y in cells[x].indices) {
                if (cells[x][y]) drawRect(QrDark, Offset(x * cell, y * cell), Size(cell, cell))
            }
        }
    }
}

package app.pickleclone.ui.peer

import androidx.compose.ui.text.style.TextAlign
import app.pickleclone.ui.resources.friend_waiting
import app.pickleclone.ui.resources.friend_not
import app.pickleclone.ui.resources.friend_request_send
import app.pickleclone.ui.saveFailure
import androidx.compose.ui.Alignment
import app.pickleclone.designsystem.InitialAvatar
import app.pickleclone.ui.resources.confirm
import app.pickleclone.ui.resources.contact_delete_phonebook
import app.pickleclone.ui.resources.contact_unlink
import app.pickleclone.ui.resources.contact_unlink_message
import app.pickleclone.ui.resources.contact_unlink_title
import app.pickleclone.ui.resources.phonebook_numbers
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import app.pickleclone.ui.resources.ask_contact
import app.pickleclone.ui.resources.ask_contact_message
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.ImeAction
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import app.pickleclone.designsystem.AskBadge
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.Chevron
import app.pickleclone.designsystem.EmptyView
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.SwitchRow
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.Contact
import app.pickleclone.protocol.ErrandProposal
import app.pickleclone.protocol.ErrandSummary
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.contact_alerts
import app.pickleclone.ui.resources.contact_alias
import app.pickleclone.ui.resources.contact_alias_empty
import app.pickleclone.ui.resources.contact_alias_invalid
import app.pickleclone.ui.resources.contact_alias_taken
import app.pickleclone.ui.resources.contact_block
import app.pickleclone.ui.resources.contact_block_title
import app.pickleclone.ui.resources.contact_block_warning
import app.pickleclone.ui.resources.contact_delete
import app.pickleclone.ui.resources.contact_delete_title
import app.pickleclone.ui.resources.contact_delete_warning
import app.pickleclone.ui.resources.contact_discard
import app.pickleclone.ui.resources.contact_errands
import app.pickleclone.ui.resources.contact_gone
import app.pickleclone.ui.resources.contact_keep_editing
import app.pickleclone.ui.resources.contact_keeps_appointment
import app.pickleclone.ui.resources.contact_level
import app.pickleclone.ui.resources.contact_no_errands
import app.pickleclone.ui.resources.contact_note
import app.pickleclone.ui.resources.contact_peer_name
import app.pickleclone.ui.resources.contact_unsaved_title
import app.pickleclone.ui.resources.contacts_failed
import app.pickleclone.ui.resources.errand_active
import app.pickleclone.ui.resources.errand_agreed
import app.pickleclone.ui.resources.errand_agreed_at
import app.pickleclone.ui.resources.errand_cancelled
import app.pickleclone.ui.resources.errand_done
import app.pickleclone.ui.resources.errand_expired
import app.pickleclone.ui.resources.errand_failed
import app.pickleclone.ui.resources.errand_waiting
import app.pickleclone.ui.resources.error_save_failed
import app.pickleclone.ui.resources.peer_proposal_cancelled
import app.pickleclone.ui.resources.peer_state_waiting
import app.pickleclone.protocol.NeverItem
import app.pickleclone.ui.resources.my_never
import app.pickleclone.ui.resources.note_pickle
import app.pickleclone.ui.resources.note_save
import app.pickleclone.ui.resources.note_unsaved
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

private const val NOTE_MAX = 500
private const val ALIAS_MAX = 20
private const val ALIAS_MIN = 2

/** 서버의 `parsePeerAlias` 가 받는 글자. */
private val ALIAS_CHARS = Regex("[가-힣A-Za-z0-9 ·(),&'\\u3005\\u3040-\\u30FF\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uFF66-\\uFF9F-]+")

/** 별명을 저장할 수 없는 까닭. */
private fun aliasProblem(alias: String, others: List<String>): StringResource? = when {
    alias.isEmpty() -> Res.string.contact_alias_empty
    alias.length < ALIAS_MIN || !ALIAS_CHARS.matches(alias) -> Res.string.contact_alias_invalid
    alias in others -> Res.string.contact_alias_taken
    else -> null
}

/** 연락처 상세: 별명·단계·당부 문구·알림·용건·삭제·차단. */
/** 「부탁하기」: 피클에게 내 말로 바로 보내고 기본 채팅을 연다(명세 16 §9). 쓰던 글은 그대로다. */
class AskPickle(val pickleName: String, val send: (String) -> Unit)

val LocalAskPickle = staticCompositionLocalOf<AskPickle?> { null }

@Composable
internal fun ContactDetail(ui: ContactsUi, id: String, onErrand: ((String) -> Unit)?, onBack: () -> Unit, onRemoved: () -> Unit, onUnlinked: () -> Unit = onRemoved) {
    val loader = rememberLoad(id) { ui.service.contacts() }
    val contact = loader.value?.contacts?.firstOrNull { it.id == id }
    PeerPage(contact?.shownName.orEmpty(), onBack) {
        LoadContent(loader, Res.string.contacts_failed) {
            if (contact == null) {
                EmptyView(stringResource(Res.string.contact_gone))
            } else {
                val others = loader.value?.contacts.orEmpty().filter { it.id != id }.map { it.alias }
                Detail(ui, contact, others, loader.reload, onErrand, onRemoved, onUnlinked)
            }
        }
    }
}

@Composable
private fun Detail(ui: ContactsUi, contact: Contact, others: List<String>, reload: () -> Unit, onErrand: ((String) -> Unit)?, onRemoved: () -> Unit, onUnlinked: () -> Unit) {
    val scope = rememberCoroutineScope()
    var alias by rememberSaveable(contact.id) { mutableStateOf(contact.alias) }
    var note by rememberSaveable(contact.id) { mutableStateOf(contact.note) }
    var removing by rememberSaveable { mutableStateOf<Removal?>(null) }
    var failed by remember { mutableStateOf(false) }
    var unlinking by rememberSaveable { mutableStateOf(false) }
    val errands = rememberLoad<List<ErrandSummary>>(contact.id) { ui.service.errands(contact.id) }
    val never = rememberLoad<List<NeverItem>>(contact.id) { ui.service.contactNever(contact.id) }
    // 확정한 용건의 약속: 시각을 보이고, 삭제·차단 전에 취소할 것을 알린다.
    var appointments by remember { mutableStateOf(emptyMap<String, ErrandProposal>()) }
    LaunchedEffect(errands.value) {
        appointments = errands.value.orEmpty().filter { it.closedReason == "agreed" }.mapNotNull { errand ->
            val r = ui.service.proposals(errand.id)
            val found = (r as? ApiResult.Ok)?.value.orEmpty().filter { it.kind == "appointment" }.maxByOrNull { it.version }
            found?.let { errand.id to it }
        }.toMap()
    }
    fun run(call: suspend () -> ApiResult<Unit>, done: () -> Unit = reload) {
        failed = false
        scope.launch { if (call() is ApiResult.Ok) done() else failed = true }
    }
    /** 별명·당부 문구를 고친 칸의 까닭. 그 칸 아래 늘 있는 한 줄에 보여, 아래 항목이 밀리지 않는다. */
    var aliasError by remember { mutableStateOf<StringResource?>(null) }
    var noteError by remember { mutableStateOf<StringResource?>(null) }
    var blockedBy by remember { mutableStateOf<StringResource?>(null) }
    var pendingLeave by remember { mutableStateOf<(() -> Unit)?>(null) }
    var leaving by remember { mutableStateOf(false) }
    val focus = LocalFocusManager.current
    // 저장한 값. 다시 읽기 전에 칸을 벗어나는 일이 겹쳐도 두 번 보내지 않는다.
    var savedAlias by remember(contact.alias) { mutableStateOf(contact.alias) }
    var savedNote by remember(contact.note) { mutableStateOf(contact.note) }

    /** 바뀐 별명을 저장한다. 저장했으면 null, 아니면 까닭. */
    suspend fun save(): StringResource? {
        val name = alias.trim()
        if (name == savedAlias) {
            aliasError = null
            return null
        }
        val problem = aliasProblem(name, others)
        aliasError = problem
        if (problem != null) return problem
        val r = ui.service.update(contact.id, alias = name)
        if (r !is ApiResult.Ok) {
            return saveFailure(r, Res.string.error_save_failed).also { aliasError = it }
        }
        savedAlias = name
        reload()
        return null
    }
    /** 당부는 「저장」을 눌러야 저장한다. */
    fun saveNote() {
        val written = note
        noteError = null
        focus.clearFocus()
        scope.launch {
            val r = ui.service.update(contact.id, note = written)
            if (r is ApiResult.Ok) {
                savedNote = written
                reload()
            } else {
                noteError = saveFailure(r, Res.string.error_save_failed)
            }
        }
    }
    val unsavedNote by rememberUpdatedState(note != savedNote)
    val saveNow by rememberUpdatedState<suspend () -> StringResource?> { save() }
    val guard = LocalLeaveGuard.current
    DisposableEffect(guard) {
        guard.check = check@{ proceed ->
            if (leaving) return@check
            leaving = true
            scope.launch {
                val problem = saveNow() ?: Res.string.note_unsaved.takeIf { unsavedNote }
                leaving = false
                if (problem == null) {
                    proceed()
                } else {
                    blockedBy = problem
                    pendingLeave = proceed
                }
            }
        }
        onDispose { guard.check = null }
    }
    // 앱을 내려 두는 것도 떠나는 것이다.
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { scope.launch { saveNow() } }
    val side = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)
    Column(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(vertical = PickleTheme.spacing.md)) {
        if (failed) ErrorBox(stringResource(Res.string.error_save_failed), side)
        InitialAvatar(contact.shownName, Modifier.align(Alignment.CenterHorizontally), look = contact.look)
        contact.friend?.let { state ->
            Text(
                stringResource(if (state == "pending") Res.string.friend_waiting else Res.string.friend_not),
                side.fillMaxWidth().padding(vertical = PickleTheme.spacing.sm),
                textAlign = TextAlign.Center,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (state == "none") {
                PickleButton(
                    stringResource(Res.string.friend_request_send),
                    {
                        scope.launch {
                            failed = ui.service.requestFriend(contact.id) !is ApiResult.Ok
                            reload()
                        }
                    },
                    side.fillMaxWidth(),
                    ButtonKind.Outline,
                )
            }
        }
        LocalAskPickle.current?.let { ask ->
            val message = stringResource(Res.string.ask_contact_message, contact.shownName)
            PickleButton(stringResource(Res.string.ask_contact, ask.pickleName), { guard.tryLeave { ask.send(message) } }, side.fillMaxWidth().padding(vertical = PickleTheme.spacing.md), ButtonKind.Outline)
        }
        contact.phonebook?.let { linked ->
            SectionTitle(stringResource(Res.string.phonebook_numbers))
            linked.numbers.forEach { ListRow(it.number, detail = stringResource(numberLabel(it))) }
        }
        Field(
            // 주소록 이름이 제목이면 이 칸은 상대의 이름이다(명세 17 §5).
            stringResource(if (contact.phonebook != null && contact.fromPhonebook) Res.string.contact_peer_name else Res.string.contact_alias),
            alias,
            {
                alias = it.take(ALIAS_MAX)
                aliasError = null
            },
            error = aliasError,
            singleLine = true,
            onDone = { focus.clearFocus() },
        ) { scope.launch { saveNow() } }
        SectionTitle(stringResource(Res.string.contact_level))
        Column(Modifier.selectableGroup()) {
            for ((level, _) in CONTACT_LEVELS) {
                val on = contact.level == level
                LevelRow(level, on) { if (!on) run({ ui.service.update(contact.id, level = level) }) }
            }
        }
        val noteTitle = stringResource(Res.string.contact_note, LocalAskPickle.current?.pickleName ?: stringResource(Res.string.note_pickle))
        SectionTitle(noteTitle)
        Field(noteTitle, note, { note = it.take(NOTE_MAX) }, error = noteError, singleLine = false, showLabel = false) {}
        PickleButton(stringResource(Res.string.note_save), { saveNote() }, side.fillMaxWidth(), ButtonKind.Outline, enabled = note != savedNote)
        never.value?.takeIf { it.isNotEmpty() }?.let { lines ->
            SectionTitle(stringResource(Res.string.my_never))
            for (line in lines) {
                ListRow(
                    line.text,
                    trailing = { PickleButton(stringResource(Res.string.contact_delete), { run({ ui.service.deleteNever(line.id) }, never.reload) }, kind = ButtonKind.TextDanger) },
                )
            }
        }
        // 저장하는 값은 「끄기」(muted)이고 보이는 스위치는 그 반대다.
        SwitchRow(stringResource(Res.string.contact_alerts), !contact.muted, { on -> run({ ui.service.update(contact.id, muted = !on) }) })
        SectionTitle(stringResource(Res.string.contact_errands))
        errands.value?.let { list ->
            if (list.isEmpty()) {
                Text(stringResource(Res.string.contact_no_errands), side.padding(vertical = PickleTheme.spacing.md), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            for (e in list) ErrandRow(e, appointments[e.id], onErrand?.let { open -> { open(e.id) } })
        }
        if (contact.phonebook != null) {
            PickleButton(stringResource(Res.string.contact_unlink), { unlinking = true }, side.fillMaxWidth(), ButtonKind.Text)
        }
        Row(Modifier.fillMaxWidth().padding(PickleTheme.spacing.sm)) {
            for (kind in Removal.entries) {
                PickleButton(stringResource(kind.label), { removing = kind }, Modifier.weight(1f), ButtonKind.TextDanger)
            }
        }
    }
    pendingLeave?.let { proceed ->
        PickleConfirmDialog(
            title = stringResource(Res.string.contact_unsaved_title),
            message = blockedBy?.let { stringResource(it) },
            confirm = stringResource(Res.string.contact_discard),
            dismiss = stringResource(Res.string.contact_keep_editing),
            danger = true,
            onDismiss = { pendingLeave = null },
            onConfirm = {
                pendingLeave = null
                proceed()
            },
        )
    }
    if (unlinking) {
        PickleConfirmDialog(
            title = stringResource(Res.string.contact_unlink_title),
            message = stringResource(Res.string.contact_unlink_message),
            confirm = stringResource(Res.string.confirm),
            dismiss = stringResource(Res.string.cancel),
            danger = true,
            onDismiss = { unlinking = false },
            onConfirm = {
                unlinking = false
                run({ ui.service.unlink(contact.id) }, onUnlinked)
            },
        )
    }
    removing?.let { kind ->
        val kept = errands.value.orEmpty().firstOrNull { appointments[it.id]?.cancellable == true }
        val warning = stringResource(kind.warning, contact.shownName)
        // 합친 줄을 지우면 주소록의 번호도 함께 지워진다(명세 17 §6).
        val numbers = if (kind == Removal.Delete && contact.phonebook != null) stringResource(Res.string.contact_delete_phonebook) else null
        val keeps = kept?.let { stringResource(Res.string.contact_keeps_appointment, it.firstLine) }
        PickleConfirmDialog(
            title = stringResource(kind.title, contact.shownName),
            message = listOfNotNull(warning, numbers, keeps).joinToString("\n\n"),
            confirm = stringResource(kind.label),
            dismiss = stringResource(Res.string.cancel),
            danger = true,
            onDismiss = { removing = null },
            onConfirm = {
                removing = null
                run({ if (kind == Removal.Delete) ui.service.delete(contact.id) else ui.service.block(contact.id) }, onRemoved)
            },
        )
    }
}

private enum class Removal(val label: StringResource, val title: StringResource, val warning: StringResource) {
    Delete(Res.string.contact_delete, Res.string.contact_delete_title, Res.string.contact_delete_warning),
    Block(Res.string.contact_block, Res.string.contact_block_title, Res.string.contact_block_warning),
}

private fun errandLabel(e: ErrandSummary): StringResource = when (e.state) {
    "held" -> Res.string.errand_waiting
    "active" -> Res.string.errand_active
    else -> when (e.closedReason) {
        "agreed" -> if (e.appointmentCancelled) Res.string.peer_proposal_cancelled else Res.string.errand_agreed
        "cancelled" -> Res.string.errand_cancelled
        "expired" -> Res.string.errand_expired
        "failed" -> Res.string.errand_failed
        else -> Res.string.errand_done
    }
}

@Composable
private fun ErrandRow(e: ErrandSummary, appointment: ErrandProposal?, onClick: (() -> Unit)?) {
    val mine = e.state == "waiting_owner"
    val start = appointment?.takeIf { e.closedReason == "agreed" && !e.appointmentCancelled }?.let { startsAtOf(it.rows) }
    // 끝난 용건의 말은 채팅 카드와 같은 서버 글이다. 옛 서버면 앱의 글을 쓴다.
    val label = e.outcomeText ?: stringResource(errandLabel(e))
    ListRow(
        e.firstLine,
        detail = when {
            mine -> null
            start != null -> stringResource(Res.string.errand_agreed_at, label, start.short())
            else -> label
        },
        onClick = onClick,
        trailing = onClick?.let { { Chevron() } },
        below = if (mine) {
            { AskBadge(stringResource(Res.string.peer_state_waiting)) }
        } else {
            null
        },
    )
}

/** 칸을 벗어나면 [onLeave] 하는 글 칸. */
@Composable
private fun Field(
    label: String,
    value: String,
    onValue: (String) -> Unit,
    error: StringResource?,
    singleLine: Boolean,
    showLabel: Boolean = true,
    onDone: (() -> Unit)? = null,
    onLeave: () -> Unit,
) {
    var focused by remember { mutableStateOf(false) }
    PickleField(
        value,
        onValue,
        label,
        Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)
            .then(if (showLabel) Modifier else Modifier.padding(top = PickleTheme.spacing.sm))
            .onFocusChanged {
            if (focused && !it.isFocused) onLeave()
            focused = it.isFocused
        },
        error = error?.let { stringResource(it) },
        // 오류가 없어도 한 줄을 두어 아래 항목이 밀리지 않는다.
        help = "",
        singleLine = singleLine,
        showLabel = showLabel,
        keyboardOptions = KeyboardOptions(imeAction = if (onDone != null) ImeAction.Done else ImeAction.Default),
        keyboardActions = KeyboardActions(onDone = { onDone?.invoke() }),
    )
}

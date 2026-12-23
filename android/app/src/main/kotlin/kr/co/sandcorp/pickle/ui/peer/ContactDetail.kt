package kr.co.sandcorp.pickle.ui.peer

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.Contact
import kr.co.sandcorp.pickle.protocol.ErrandSummary
import kr.co.sandcorp.pickle.ui.SubPage

private const val NOTE_MAX = 500
private const val ALIAS_MAX = 20
private const val ALIAS_MIN = 2

/** 서버의 `parsePeerAlias` 가 받는 글자. */
private val ALIAS_CHARS = Regex("[가-힣A-Za-z0-9 ·(),&'-]+")

/** 별명을 저장할 수 없는 까닭. */
private fun aliasProblem(alias: String, others: List<String>): Int? = when {
    alias.isEmpty() -> R.string.contact_alias_empty
    alias.length < ALIAS_MIN || !ALIAS_CHARS.matches(alias) -> R.string.contact_alias_invalid
    alias in others -> R.string.contact_alias_taken
    else -> null
}

/** 연락처 상세: 별명·단계·당부 문구·알림 끄기·용건·삭제·차단. */
@Composable
internal fun ContactDetail(ui: ContactsUi, id: String, onErrand: ((String) -> Unit)?, onBack: () -> Unit, onRemoved: () -> Unit) {
    val loader = rememberLoad(id) { ui.service.contacts() }
    val contact = loader.value?.contacts?.firstOrNull { it.id == id }
    SubPage(contact?.alias.orEmpty(), onBack) {
        LoadContent(loader, R.string.contacts_failed) {
            if (contact == null) {
                Centered(stringResource(R.string.contact_gone))
            } else {
                val others = loader.value?.contacts.orEmpty().filter { it.id != id }.map { it.alias }
                Detail(ui, contact, others, loader.reload, onErrand, onRemoved)
            }
        }
    }
}

@Composable
private fun Detail(ui: ContactsUi, contact: Contact, others: List<String>, reload: () -> Unit, onErrand: ((String) -> Unit)?, onRemoved: () -> Unit) {
    val scope = rememberCoroutineScope()
    var alias by rememberSaveable(contact.id) { mutableStateOf(contact.alias) }
    var note by rememberSaveable(contact.id) { mutableStateOf(contact.note) }
    var removing by rememberSaveable { mutableStateOf<Removal?>(null) }
    var failed by remember { mutableStateOf(false) }
    val errands = rememberLoad<List<ErrandSummary>>(contact.id) { ui.service.errands(contact.id) }
    var hasAppointment by remember { mutableStateOf(false) }
    LaunchedEffect(errands.value) {
        hasAppointment = errands.value.orEmpty().filter { it.closedReason == "agreed" }.any { errand ->
            val r = ui.service.proposals(errand.id)
            r is ApiResult.Ok && r.value.any { it.kind == "appointment" && it.cancellable }
        }
    }
    fun run(call: suspend () -> ApiResult<Unit>, done: () -> Unit = reload) {
        failed = false
        scope.launch { if (call() is ApiResult.Ok) done() else failed = true }
    }
    /** 별명·당부 문구를 고친 칸의 까닭. 그 칸 아래 늘 있는 한 줄에 보여, 아래 항목이 밀리지 않는다. */
    var aliasError by remember { mutableStateOf<Int?>(null) }
    var noteError by remember { mutableStateOf<Int?>(null) }
    var blockedBy by remember { mutableStateOf<Int?>(null) }
    var pendingLeave by remember { mutableStateOf<(() -> Unit)?>(null) }
    var leaving by remember { mutableStateOf(false) }
    val focus = LocalFocusManager.current
    // 저장한 값. 다시 읽기 전에 칸을 벗어나는 일이 겹쳐도 두 번 보내지 않는다.
    var savedAlias by remember(contact.alias) { mutableStateOf(contact.alias) }
    var savedNote by remember(contact.note) { mutableStateOf(contact.note) }

    /** 바뀐 칸을 저장한다. 다 저장했으면 null, 아니면 까닭. 저장할 수 없는 별명이어도 당부 문구는 저장한다. */
    suspend fun save(): Int? {
        val name = alias.trim()
        val problem = if (name != savedAlias) aliasProblem(name, others) else null
        val newAlias = name.takeIf { it != savedAlias && problem == null }
        val newNote = note.takeIf { it != savedNote }
        aliasError = problem
        noteError = null
        if (newAlias == null && newNote == null) return problem
        if (ui.service.update(contact.id, note = newNote, alias = newAlias) !is ApiResult.Ok) {
            if (newAlias != null) aliasError = R.string.error_save_failed else noteError = R.string.error_save_failed
            return R.string.error_save_failed
        }
        newAlias?.let { savedAlias = it }
        newNote?.let { savedNote = it }
        reload()
        return problem
    }
    val saveNow by rememberUpdatedState<suspend () -> Int?> { save() }
    val guard = LocalLeaveGuard.current
    DisposableEffect(guard) {
        guard.check = check@{ proceed ->
            if (leaving) return@check
            leaving = true
            scope.launch {
                val problem = saveNow()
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
    Column(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState())) {
        if (failed) ErrorText(stringResource(R.string.error_save_failed))
        Field(
            R.string.contact_alias,
            alias,
            {
                alias = it.take(ALIAS_MAX)
                aliasError = null
            },
            error = aliasError,
            singleLine = true,
            onDone = { focus.clearFocus() },
        ) { scope.launch { saveNow() } }
        Section(R.string.contact_level)
        for ((level, label) in CONTACT_LEVELS) {
            val on = contact.level == level
            Row(
                Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget)
                    .selectable(selected = on, role = Role.RadioButton) { if (!on) run({ ui.service.update(contact.id, level = level) }) }
                    .padding(horizontal = PickleTheme.spacing.screenHorizontal),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RadioButton(selected = on, onClick = null)
                Text(
                    stringResource(label),
                    modifier = Modifier.padding(start = PickleTheme.spacing.md),
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurface,
                )
            }
        }
        Field(R.string.contact_note, note, { note = it.take(NOTE_MAX) }, error = noteError, singleLine = false) { scope.launch { saveNow() } }
        Row(
            Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget)
                .toggleable(value = contact.muted, role = Role.Switch) { on -> run({ ui.service.update(contact.id, muted = on) }) }
                .padding(horizontal = PickleTheme.spacing.screenHorizontal),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(stringResource(R.string.contact_mute), modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
            Switch(checked = contact.muted, onCheckedChange = null)
        }
        Section(R.string.contact_errands)
        errands.value?.let { list ->
            if (list.isEmpty()) Note(stringResource(R.string.contact_no_errands), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal))
            for (e in list) PeerRow(e.firstLine, stringResource(errandLabel(e)), onClick = onErrand?.let { open -> { open(e.id) } })
        }
        Row(Modifier.fillMaxWidth().padding(PickleTheme.spacing.sm)) {
            for (kind in Removal.entries) {
                TextButton(onClick = { removing = kind }, modifier = Modifier.weight(1f)) {
                    Text(stringResource(kind.label), color = MaterialTheme.colorScheme.error)
                }
            }
        }
    }
    pendingLeave?.let { proceed ->
        AlertDialog(
            onDismissRequest = { pendingLeave = null },
            text = { blockedBy?.let { Text(stringResource(it)) } },
            confirmButton = { TextButton(onClick = { pendingLeave = null }) { Text(stringResource(R.string.contact_keep_editing)) } },
            dismissButton = {
                TextButton(onClick = {
                    pendingLeave = null
                    proceed()
                }) { Text(stringResource(R.string.contact_discard), color = MaterialTheme.colorScheme.error) }
            },
        )
    }
    removing?.let { kind ->
        AlertDialog(
            onDismissRequest = { removing = null },
            title = { Text(stringResource(kind.label)) },
            text = {
                Column {
                    Text(stringResource(kind.warning, contact.alias))
                    if (hasAppointment) Text(stringResource(R.string.contact_keeps_appointment))
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    removing = null
                    run({ if (kind == Removal.Delete) ui.service.delete(contact.id) else ui.service.block(contact.id) }, onRemoved)
                }) { Text(stringResource(kind.label), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { removing = null }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}

private enum class Removal(val label: Int, val warning: Int) {
    Delete(R.string.contact_delete, R.string.contact_delete_warning),
    Block(R.string.contact_block, R.string.contact_block_warning),
}

private fun errandLabel(e: ErrandSummary): Int = when (e.state) {
    "held", "waiting_owner" -> R.string.errand_waiting
    "active" -> R.string.errand_active
    else -> when (e.closedReason) {
        "agreed" -> if (e.appointmentCancelled) R.string.peer_proposal_cancelled else R.string.errand_agreed
        "cancelled" -> R.string.errand_cancelled
        "expired" -> R.string.errand_expired
        "failed" -> R.string.errand_failed
        else -> R.string.errand_done
    }
}

@Composable
private fun Section(title: Int) {
    Text(
        stringResource(title),
        modifier = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

/** 칸을 벗어나면 [onLeave] 하는 글 칸. 저장 버튼은 없다. */
@Composable
private fun Field(
    label: Int,
    value: String,
    onValue: (String) -> Unit,
    error: Int?,
    singleLine: Boolean,
    onDone: (() -> Unit)? = null,
    onLeave: () -> Unit,
) {
    var focused by remember { mutableStateOf(false) }
    OutlinedTextField(
        value,
        onValue,
        label = { Text(stringResource(label)) },
        singleLine = singleLine,
        isError = error != null,
        supportingText = { Text(error?.let { stringResource(it) }.orEmpty()) },
        keyboardOptions = KeyboardOptions(imeAction = if (onDone != null) ImeAction.Done else ImeAction.Default),
        keyboardActions = KeyboardActions(onDone = { onDone?.invoke() }),
        modifier = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal).onFocusChanged {
            if (focused && !it.isFocused) onLeave()
            focused = it.isFocused
        },
    )
}

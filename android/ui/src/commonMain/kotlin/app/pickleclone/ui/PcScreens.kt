package app.pickleclone.ui

import app.pickleclone.codePointLength
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import org.jetbrains.compose.resources.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import app.pickleclone.designsystem.AddButton
import app.pickleclone.designsystem.BottomDock
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.Chevron
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.ResultKind
import app.pickleclone.designsystem.ResultLine
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.Text
import app.pickleclone.designsystem.breakAtSeparators
import app.pickleclone.designsystem.revealText
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.PC_LEVELS
import app.pickleclone.protocol.PcAdd
import app.pickleclone.protocol.PcCommand
import app.pickleclone.protocol.PcItem
import app.pickleclone.protocol.PcLinks
import app.pickleclone.protocol.ScreenPreview
import app.pickleclone.protocol.pairCodeFromQr
import app.pickleclone.ui.peer.QrScanBlocked
import app.pickleclone.ui.peer.QrScanner
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.contact_scan
import app.pickleclone.ui.resources.devices_last_seen
import app.pickleclone.ui.resources.pc_add
import app.pickleclone.ui.resources.pc_add_failed
import app.pickleclone.ui.resources.pc_apply_level
import app.pickleclone.ui.resources.pc_apply_message
import app.pickleclone.ui.resources.pc_apply_title
import app.pickleclone.ui.resources.pc_code
import app.pickleclone.ui.resources.pc_code_invalid
import app.pickleclone.ui.resources.pc_disconnect
import app.pickleclone.ui.resources.pc_disconnect_failed
import app.pickleclone.ui.resources.pc_disconnect_message
import app.pickleclone.ui.resources.pc_disconnect_title
import app.pickleclone.ui.resources.pc_empty
import app.pickleclone.ui.resources.pc_exit_code
import app.pickleclone.ui.resources.pc_history
import app.pickleclone.ui.resources.pc_history_empty
import app.pickleclone.ui.resources.pc_history_failed
import app.pickleclone.ui.resources.pc_level
import app.pickleclone.ui.resources.pc_level_above
import app.pickleclone.ui.resources.pc_level_raise
import app.pickleclone.ui.resources.pc_level_raise_title
import app.pickleclone.ui.resources.pc_linked
import app.pickleclone.ui.resources.pc_load_failed
import app.pickleclone.ui.resources.pc_model_notice
import app.pickleclone.ui.resources.pc_name
import app.pickleclone.ui.resources.pc_name_invalid
import app.pickleclone.ui.resources.pc_name_taken
import app.pickleclone.ui.resources.pc_not_verified
import app.pickleclone.ui.resources.pc_offline
import app.pickleclone.ui.resources.pc_online
import app.pickleclone.ui.resources.pc_outcome_approved
import app.pickleclone.ui.resources.pc_outcome_blocked
import app.pickleclone.ui.resources.pc_outcome_failed
import app.pickleclone.ui.resources.pc_outcome_ran
import app.pickleclone.ui.resources.pc_outcome_rejected
import app.pickleclone.ui.resources.pc_outcome_stopped
import app.pickleclone.ui.resources.pc_outcome_unknown
import app.pickleclone.ui.resources.pc_outdated
import app.pickleclone.ui.resources.pc_qr_other
import app.pickleclone.ui.resources.pc_rename
import app.pickleclone.ui.resources.pc_save_failed
import app.pickleclone.ui.resources.pc_scan_unavailable
import app.pickleclone.ui.resources.pc_status
import app.pickleclone.ui.resources.pc_unknown
import app.pickleclone.ui.resources.permission_always
import app.pickleclone.ui.resources.permission_answer_failed
import app.pickleclone.ui.resources.permission_irreversible
import app.pickleclone.ui.resources.permission_load_error
import app.pickleclone.ui.resources.permission_needed
import app.pickleclone.ui.resources.qr_unavailable
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource
import kotlin.coroutines.cancellation.CancellationException
import org.jetbrains.compose.resources.StringResource

/** 「내 PC」 화면과 상한 확인이 쓰는 것. */
class PcUi(
    val links: PcLinks,
    /** PC 가 붙거나 떨어졌다(`pc.status`). */
    val changes: Flow<Unit> = emptyFlow(),
    /** 지금 자율 수준. 못 받으면 null. */
    val level: suspend () -> String? = { null },
    val levelChanges: Flow<String> = emptyFlow(),
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
) {
    /** 승인을 보낸 상태. 카드가 화면 밖으로 나갔다 와도 남는다. */
    internal val approvals = mutableStateMapOf<String, PcApproval>()

    /** 확인한 창 그림. 카드가 화면 밖으로 나갔다 와도 다시 받지 않는다(서버는 10분만 둔다). */
    internal val previews = mutableStateMapOf<ScreenPreview, ImageBitmap>()

    // 서명할 수 없는 입력(정수가 아닌 수 등)은 보내지 못한 것으로 둔다.
    internal fun approve(requestId: String, request: PcRequest) = send(requestId) { links.approve(requestId, request.statement, request.input) }

    internal fun approve(requestId: String, request: PcScreenRequest) = send(requestId) { links.approveScreen(requestId, request.nonce, request.message) }

    private fun send(requestId: String, approval: suspend () -> ApiResult<Unit>) {
        if (approvals[requestId] == PcApproval.Sending) return
        approvals[requestId] = PcApproval.Sending
        scope.launch {
            val result = runCatching { approval() }
            approvals[requestId] = result.fold(::approvalAfter) { PcApproval.Failed(Res.string.permission_answer_failed) }
        }
    }
}

val LocalPcs = staticCompositionLocalOf<PcUi?> { null }

/** PC 창의 QR 을 읽는 것. 없으면 코드는 손으로만 넣는다. */
val LocalPairScanner = staticCompositionLocalOf<QrScanner?> { null }

internal const val PC_NEW = "new"

/** 이 뒤에 PC 의 id 를 붙이면 그 PC 의 허락 수준을 고르는 화면. */
internal const val PC_LEVEL = "level/"

private const val MAX_PC_NAME = 20

private fun levelName(level: String): StringResource = when (level) {
    "ask_irreversible" -> Res.string.permission_irreversible
    "ask_when_needed" -> Res.string.permission_needed
    else -> Res.string.permission_always
}

/** 목록·추가·상세·허락 수준. [open] 은 [PC_NEW], [PC_LEVEL] 이 붙은 id, 연 PC 의 id 중 하나. */
@Composable
internal fun PcPages(ui: PcUi, open: String?, onOpen: (String?) -> Unit) {
    var items by remember { mutableStateOf<List<PcItem>?>(null) }
    var failed by remember { mutableStateOf(false) }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(ui) { ui.changes.collect { attempt++ } }
    LaunchedEffect(ui, attempt, open) {
        val r = ui.links.list()
        if (r is ApiResult.Ok) items = r.value
        failed = r !is ApiResult.Ok
    }
    val list = items
    when {
        list == null -> Box(Modifier.fillMaxSize()) {
            if (failed) LoadFailed(stringResource(Res.string.pc_load_failed), { failed = false; attempt++ })
            else Progress(Modifier.align(Alignment.Center))
        }
        open == PC_NEW -> AddPc(ui, list.map { it.name }) { onOpen(null) }
        open?.startsWith(PC_LEVEL) == true -> {
            val item = list.firstOrNull { it.view.id == open.removePrefix(PC_LEVEL) }
            val record = item?.record
            if (item != null && record != null) PcLevel(ui, item, record.level) { onOpen(item.view.id) }
        }
        open != null -> {
            val item = list.firstOrNull { it.view.id == open }
            // 방금 추가했거나 끊은 것은 다시 읽기 전의 목록에 없을 수 있다.
            if (item != null) PcDetail(ui, item, list, { attempt++ }, { onOpen(PC_LEVEL + item.view.id) }) { onOpen(null) }
        }
        else -> LazyColumn(Modifier.fillMaxSize()) {
            // 「연결된 앱」의 연결 구역과 같은 배치: 구역 제목, 빈 상태 한 줄, 바로 아래 추가 버튼.
            item { SectionTitle(stringResource(Res.string.pc_linked)) }
            if (list.isEmpty()) item {
                Text(
                    stringResource(Res.string.pc_empty),
                    Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
                    style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            items(list, key = { it.view.id }) { pc ->
                ListRow(pc.name, detail = connectionText(pc), onClick = { onOpen(pc.view.id) }, trailing = { Chevron() })
            }
            item { AddButton(stringResource(Res.string.pc_add), { onOpen(PC_NEW) }) }
        }
    }
}

@Composable
private fun connectionText(pc: PcItem): String {
    if (pc.view.online) return stringResource(Res.string.pc_online)
    val off = stringResource(Res.string.pc_offline)
    val seen = pc.view.lastSeenAt?.let(::createdLabel) ?: return off
    return "$off · " + stringResource(Res.string.devices_last_seen, seen)
}

private fun validName(name: String) = name.isNotEmpty() && name.codePointLength() <= MAX_PC_NAME && name.none { it.isISOControl() }

@Composable
private fun AddPc(ui: PcUi, taken: List<String>, onAdded: () -> Unit) {
    var code by rememberSaveable { mutableStateOf("") }
    var name by rememberSaveable { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var codeError by remember { mutableStateOf<StringResource?>(null) }
    var nameError by remember { mutableStateOf<StringResource?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val notVerified = stringResource(Res.string.pc_not_verified)
    val addFailed = stringResource(Res.string.pc_add_failed)

    val scanner = LocalPairScanner.current
    /** 보일 글과 거기 끼울 까닭. */
    var scanError by remember { mutableStateOf<Pair<StringResource, StringResource?>?>(null) }

    fun scan(with: QrScanner) {
        scanError = null
        codeError = null
        scope.launch {
            try {
                val text = with.scan() ?: return@launch
                // 채우기만 한다. 추가는 사람이 누른다.
                val found = pairCodeFromQr(text)
                if (found == null) scanError = Res.string.pc_qr_other to null else code = found
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                scanError = Res.string.pc_scan_unavailable to ((e as? QrScanBlocked)?.reason ?: Res.string.qr_unavailable)
            }
        }
    }

    fun add() {
        val trimmed = name.trim()
        codeError = null
        error = null
        nameError = when {
            !validName(trimmed) -> Res.string.pc_name_invalid
            trimmed in taken -> Res.string.pc_name_taken
            else -> null
        }
        if (nameError != null) return
        busy = true
        scope.launch {
            when (val r = ui.links.add(code, trimmed)) {
                is PcAdd.Added -> onAdded()
                PcAdd.BadCode -> codeError = Res.string.pc_code_invalid
                PcAdd.NotVerified -> error = notVerified
                is PcAdd.Refused -> error = r.error?.message?.takeIf { it.isNotBlank() } ?: addFailed
                PcAdd.Offline -> error = addFailed
            }
            busy = false
        }
    }

    Column(Modifier.fillMaxSize()) {
        Column(
            Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = PickleTheme.spacing.screenHorizontal),
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        ) {
            PickleField(
                code, { code = it; codeError = null }, stringResource(Res.string.pc_code),
                error = codeError?.let { stringResource(it) }, enabled = !busy,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, autoCorrectEnabled = false, keyboardType = KeyboardType.Ascii),
            )
            scanner?.let { PickleButton(stringResource(Res.string.contact_scan), { scan(it) }, Modifier.fillMaxWidth(), ButtonKind.Outline, enabled = !busy) }
            scanError?.let { (text, why) -> ErrorBox(if (why == null) stringResource(text) else stringResource(text, stringResource(why))) }
            PickleField(name, { name = it; nameError = null }, stringResource(Res.string.pc_name), error = nameError?.let { stringResource(it) }, enabled = !busy)
            Text(stringResource(Res.string.pc_model_notice), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            error?.let { ErrorBox(it) }
        }
        BottomDock {
            PickleButton(stringResource(Res.string.pc_add), ::add, Modifier.fillMaxWidth(), enabled = !busy && code.isNotBlank() && name.isNotBlank())
        }
    }
}

@Composable
private fun PcDetail(ui: PcUi, pc: PcItem, all: List<PcItem>, reload: () -> Unit, onLevel: () -> Unit, onGone: () -> Unit) {
    var name by rememberSaveable(pc.view.id) { mutableStateOf(pc.name) }
    var busy by remember { mutableStateOf(false) }
    var nameError by remember { mutableStateOf<StringResource?>(null) }
    var error by remember { mutableStateOf<StringResource?>(null) }
    var confirming by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val record = pc.record

    fun run(action: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            action()
            busy = false
        }
    }

    fun rename() {
        val trimmed = name.trim()
        nameError = when {
            !validName(trimmed) -> Res.string.pc_name_invalid
            all.any { it.view.id != pc.view.id && it.name == trimmed } -> Res.string.pc_name_taken
            else -> null
        }
        if (nameError != null) return
        run {
            val r = ui.links.rename(pc.view.id, trimmed)
            if (r is ApiResult.Ok) reload() else error = saveFailure(r, Res.string.pc_save_failed)
        }
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        val side = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm)
        if (pc.view.outdated) Box(side) { ErrorBox(stringResource(Res.string.pc_outdated)) }
        if (record == null) Box(side) { ErrorBox(stringResource(Res.string.pc_unknown)) }
        SectionTitle(stringResource(Res.string.pc_name))
        Column(side, verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            PickleField(
                name, { name = it; nameError = null }, stringResource(Res.string.pc_name),
                error = nameError?.let { stringResource(it) }, enabled = !busy, showLabel = false,
            )
            PickleButton(stringResource(Res.string.pc_rename), ::rename, Modifier.fillMaxWidth(), ButtonKind.Outline, enabled = !busy && name.trim() != pc.name)
        }
        SectionTitle(stringResource(Res.string.pc_status))
        ListRow(connectionText(pc))
        if (record != null) ListRow(stringResource(Res.string.pc_level), detail = stringResource(levelName(record.level)), onClick = onLevel, trailing = { Chevron() })
        error?.let { Box(side) { ErrorBox(stringResource(it)) } }
        PcAppSection(ui, pc)
        PcCommandHistory(ui, pc.view.id)
        Box(side) {
            PickleButton(stringResource(Res.string.pc_disconnect), { confirming = true }, Modifier.fillMaxWidth(), ButtonKind.TextDanger, enabled = !busy)
        }
    }
    if (confirming) {
        PickleConfirmDialog(
            title = stringResource(Res.string.pc_disconnect_title, pc.name),
            confirm = stringResource(Res.string.pc_disconnect),
            onConfirm = {
                confirming = false
                run { if (ui.links.delete(pc.view.id) is ApiResult.Ok) onGone() else error = Res.string.pc_disconnect_failed }
            },
            onDismiss = { confirming = false },
            message = stringResource(Res.string.pc_disconnect_message),
            dismiss = stringResource(Res.string.cancel),
            danger = true,
        )
    }
}

/**
 * 이 PC 의 허락 수준(명세 08 §8). 고르면 서명해 보내고 [onDone]. 피클 전체의 수준보다 높은 것은 PC 에서 효과가 없어 고를 수 없다.
 */
@Composable
private fun PcLevel(ui: PcUi, pc: PcItem, current: String, onDone: () -> Unit) {
    var overall by remember { mutableStateOf<String?>(null) }
    var failed by remember { mutableStateOf(false) }
    var attempt by remember { mutableIntStateOf(0) }
    var busy by remember { mutableStateOf(false) }
    var saveFailed by remember { mutableStateOf(false) }
    var confirming by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(ui, attempt) {
        val level = ui.level()
        overall = level
        failed = level == null
    }
    LaunchedEffect(ui) { ui.levelChanges.collect { overall = it; failed = false } }
    val scope = rememberCoroutineScope()
    val ceiling = overall
    if (ceiling == null) {
        Box(Modifier.fillMaxSize()) {
            if (failed) LoadFailed(stringResource(Res.string.permission_load_error), { failed = false; attempt++ })
            else Progress(Modifier.align(Alignment.Center))
        }
        return
    }

    fun choose(level: String) {
        busy = true
        saveFailed = false
        scope.launch {
            if (ui.links.choose(pc, level, ceiling)) onDone() else saveFailed = true
            busy = false
        }
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        for (level in PC_LEVELS) {
            val selected = level == current
            val allowed = PC_LEVELS.indexOf(level) <= PC_LEVELS.indexOf(ceiling)
            ListRow(
                stringResource(levelName(level)),
                Modifier.selectable(selected = selected, enabled = allowed && !busy, role = Role.RadioButton) {
                    when {
                        selected -> onDone()
                        PC_LEVELS.indexOf(level) > PC_LEVELS.indexOf(current) -> confirming = level
                        else -> choose(level)
                    }
                },
                detail = if (allowed) null else stringResource(Res.string.pc_level_above),
                enabled = allowed,
                trailing = { RadioButton(selected = selected, onClick = null, enabled = allowed) },
            )
        }
        if (saveFailed) ErrorBox(stringResource(Res.string.pc_save_failed), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md))
    }
    confirming?.let { level ->
        PickleConfirmDialog(
            title = stringResource(Res.string.pc_level_raise_title, pc.name),
            confirm = stringResource(Res.string.pc_level_raise),
            onConfirm = {
                confirming = null
                choose(level)
            },
            onDismiss = { confirming = null },
            message = stringResource(Res.string.pc_apply_message, stringResource(levelName(level))),
            dismiss = stringResource(Res.string.cancel),
        )
    }
}

/** 그 PC 에서 한 일. 기록을 모르는 서버(404)에서는 구역째 없다. */
@Composable
private fun PcCommandHistory(ui: PcUi, pcId: String) {
    var result by remember(pcId) { mutableStateOf<ApiResult<List<PcCommand>>?>(null) }
    LaunchedEffect(ui, pcId) { result = ui.links.commands(pcId) }
    val current = result ?: return
    if (current is ApiResult.Failure && current.status == 404) return
    val side = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm)
    SectionTitle(stringResource(Res.string.pc_history))
    if (current !is ApiResult.Ok) {
        Box(side) { ErrorBox(stringResource(Res.string.pc_history_failed)) }
        return
    }
    if (current.value.isEmpty()) Text(stringResource(Res.string.pc_history_empty), side, color = MaterialTheme.colorScheme.onSurfaceVariant)
    for (command in current.value) {
        val (kind, outcome) = when (command.end ?: command.outcome) {
            "stopped" -> ResultKind.Declined to Res.string.pc_outcome_stopped
            "unknown" -> ResultKind.Failed to Res.string.pc_outcome_unknown
            "rejected" -> ResultKind.Declined to Res.string.pc_outcome_rejected
            "blocked" -> ResultKind.Declined to Res.string.pc_outcome_blocked
            "failed" -> ResultKind.Failed to Res.string.pc_outcome_failed
            "approved" -> ResultKind.Succeeded to Res.string.pc_outcome_approved
            else -> ResultKind.Succeeded to Res.string.pc_outcome_ran
        }
        val exit = command.exitCode?.takeIf { it != 0 }?.let { stringResource(Res.string.pc_exit_code, it) }
        val whenText = createdLabel(command.createdAt)
        Column(side, verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xxs)) {
            ResultLine(kind, listOfNotNull(command.statusText ?: stringResource(outcome), exit, whenText).joinToString(" · "))
            val detail = revealText(command.detail)
            Text(breakAtSeparators(detail).text, Modifier.clearAndSetSemantics { text = AnnotatedString(detail.text) }, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

/**
 * 앱을 열 때와 수준이 바뀔 때 PC 의 상한을 맞춘다(명세 08 §8): 낮추기·다시 서명은 조용히, 올리기는 물어본다.
 */
@Composable
fun PcCapHost(ui: PcUi) {
    var attempt by remember { mutableIntStateOf(0) }
    var ask by remember { mutableStateOf<Pair<List<PcItem>, String>?>(null) }
    val scope = rememberCoroutineScope()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { attempt++ }
    LaunchedEffect(ui) { ui.levelChanges.collect { attempt++ } }
    LaunchedEffect(ui, attempt) {
        if (!ui.links.hasRecords) return@LaunchedEffect
        val level = ui.level() ?: return@LaunchedEffect
        val raise = ui.links.sync(level)
        ask = if (raise.isEmpty()) null else raise to level
    }
    val (pcs, level) = ask ?: return
    PickleConfirmDialog(
        title = stringResource(Res.string.pc_apply_title, pcs.joinToString(", ") { "「${it.name}」" }),
        confirm = stringResource(Res.string.pc_apply_level),
        onConfirm = {
            ask = null
            // 못 보내면 다음에 앱을 열 때 다시 묻는다.
            scope.launch { ui.links.raise(pcs, level) }
        },
        onDismiss = {
            ask = null
            ui.links.decline(pcs, level)
        },
        message = stringResource(Res.string.pc_apply_message, stringResource(levelName(level))),
        dismiss = stringResource(Res.string.cancel),
    )
}

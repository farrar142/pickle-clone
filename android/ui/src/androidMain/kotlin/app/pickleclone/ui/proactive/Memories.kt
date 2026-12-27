package app.pickleclone.ui.proactive

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.EmptyView
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.Text
import app.pickleclone.designsystem.TopTabs
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.MarkedRule
import app.pickleclone.protocol.Memory
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.RulesResponse
import app.pickleclone.protocol.confirmMemory
import app.pickleclone.protocol.confirmRule
import app.pickleclone.protocol.deleteAllMemories
import app.pickleclone.protocol.deleteMemory
import app.pickleclone.protocol.deleteRule
import app.pickleclone.protocol.memories
import app.pickleclone.protocol.resumeRule
import app.pickleclone.protocol.rules
import app.pickleclone.ui.SecureScreen
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.memories_confirm
import app.pickleclone.ui.resources.memories_confirmed
import app.pickleclone.ui.resources.memories_date_pattern
import app.pickleclone.ui.resources.memories_delete
import app.pickleclone.ui.resources.memories_delete_all
import app.pickleclone.ui.resources.memories_delete_all_confirm
import app.pickleclone.ui.resources.memories_delete_all_warning
import app.pickleclone.ui.resources.memories_delete_confirm
import app.pickleclone.ui.resources.memories_empty
import app.pickleclone.ui.resources.memories_learned
import app.pickleclone.ui.resources.memories_load_failed
import app.pickleclone.ui.resources.memories_save_failed
import app.pickleclone.ui.resources.memories_source_calendar
import app.pickleclone.ui.resources.memories_source_gmail
import app.pickleclone.ui.resources.memories_source_naver
import app.pickleclone.ui.resources.memories_told
import app.pickleclone.ui.resources.rules_delete_confirm
import app.pickleclone.ui.resources.rules_delete_warning
import app.pickleclone.ui.resources.rules_marked
import app.pickleclone.ui.resources.rules_paused
import app.pickleclone.ui.resources.rules_resume
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import org.jetbrains.compose.resources.StringResource

internal const val MEMORIES_READY = true

/** 「피클이 아는 것」: 「내가 알려 준 것」([facts])과 「메일·일정에서 알게 된 것」. 서버 기능이 꺼져 있으면 [facts] 만 있다. */
@Composable
fun KnownByPickle(factsEmpty: suspend () -> Boolean, facts: @Composable () -> Unit) {
    if (!LocalProactive.current.ready.memories) return facts()
    val server = LocalProactive.current.server
    val on = serverFeatureOn()
    // 고르기 전에는 null: 「내가 알려 준 것」이 비고 알게 된 것이 있으면 그 탭으로 연다.
    var sub by rememberSaveable { mutableStateOf<Int?>(null) }
    LaunchedEffect(server, on) {
        if (!on || server == null || sub != null || !factsEmpty()) return@LaunchedEffect
        val r = server.sessions.authorized { server.api.memories(it) }
        if (sub == null && r is ApiResult.Ok && r.value.isNotEmpty()) sub = 1
    }
    if (on) SecureScreen()
    Column(Modifier.fillMaxSize()) {
        if (on) {
            TopTabs(listOf(stringResource(Res.string.memories_told), stringResource(Res.string.memories_learned)), sub ?: 0, { sub = it })
        }
        if (on && sub == 1 && server != null) {
            Box(Modifier.weight(1f)) { LearnedMemories(server) }
        } else {
            if (server != null) MarkedRules(server, Modifier.weight(1f, fill = false))
            Box(Modifier.weight(1f)) { facts() }
        }
    }
}

/** 메일·일정에서 알게 된 것. */
@Composable
private fun LearnedMemories(server: ProactiveServer) {
    val scope = rememberCoroutineScope()
    var version by remember { mutableIntStateOf(0) }
    var loaded by remember { mutableStateOf<List<Memory>?>(null) }
    var loadFailed by remember { mutableStateOf(false) }
    var saveFailed by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var deletingAll by rememberSaveable { mutableStateOf(false) }

    LaunchedEffect(server) { server.events.collect { if (it.type == "memory.updated") version++ } }
    LaunchedEffect(server, version) {
        val r = server.sessions.authorized { server.api.memories(it) }
        loadFailed = r !is ApiResult.Ok
        if (r is ApiResult.Ok) loaded = r.value
    }

    fun act(call: suspend (String) -> ApiResult<Unit>) {
        if (busy) return
        busy = true
        saveFailed = false
        scope.launch {
            saveFailed = server.sessions.authorized(call) !is ApiResult.Ok
            busy = false
            version++
        }
    }

    val list = loaded
    when {
        list == null -> if (loadFailed) {
            LoadFailed(stringResource(Res.string.memories_load_failed), { version++ })
        } else {
            Box(Modifier.fillMaxSize(), Alignment.Center) { Progress() }
        }
        list.isEmpty() -> EmptyView(stringResource(Res.string.memories_empty))
        else -> LazyColumn(Modifier.fillMaxSize()) {
            if (saveFailed) item { ErrorBox(stringResource(Res.string.memories_save_failed), Modifier.padding(PickleTheme.spacing.screenHorizontal)) }
            items(list, key = { it.id }) { memory ->
                MemoryRow(memory, !busy, onConfirm = { act { server.api.confirmMemory(it, memory.id) } }) {
                    act { server.api.deleteMemory(it, memory.id) }
                }
            }
            item {
                PickleButton(stringResource(Res.string.memories_delete_all), { deletingAll = true }, Modifier.fillMaxWidth(), ButtonKind.TextDanger, enabled = !busy)
            }
        }
    }
    if (deletingAll && !list.isNullOrEmpty()) {
        PickleConfirmDialog(
            title = stringResource(Res.string.memories_delete_all_confirm, list.size),
            confirm = stringResource(Res.string.memories_delete_all),
            onConfirm = {
                deletingAll = false
                act { server.api.deleteAllMemories(it) }
            },
            onDismiss = { deletingAll = false },
            message = stringResource(Res.string.memories_delete_all_warning),
            dismiss = stringResource(Res.string.cancel),
            danger = true,
        )
    }
}

@Composable
private fun MemoryRow(memory: Memory, enabled: Boolean, onConfirm: () -> Unit, onDelete: () -> Unit) {
    val meta = "${sourceName(memory.source)} · ${memory.date?.let { eventDay(it) } ?: day(memory.observedAt)}"
    ConfirmRow(
        id = memory.id,
        text = memory.text,
        meta = if (memory.confirmed) "$meta · ${stringResource(Res.string.memories_confirmed)}" else meta,
        confirmable = !memory.confirmed,
        enabled = enabled,
        deleteTitle = stringResource(Res.string.memories_delete_confirm),
        deleteWarning = stringResource(Res.string.memories_delete_all_warning),
        onConfirm = onConfirm,
        onDelete = onDelete,
    )
}

/** 글 전체를 보이고 「맞아요」와 삭제를 두는 줄. 글을 자르지 않는다. */
@Composable
private fun ConfirmRow(
    id: String,
    text: String,
    meta: String?,
    confirmable: Boolean,
    enabled: Boolean,
    deleteTitle: String,
    deleteWarning: String,
    onConfirm: () -> Unit,
    onDelete: () -> Unit,
    confirmLabel: String = stringResource(Res.string.memories_confirm),
) {
    var confirming by rememberSaveable(id) { mutableStateOf(false) }
    if (confirming) {
        PickleConfirmDialog(
            title = deleteTitle,
            confirm = stringResource(Res.string.memories_delete),
            onConfirm = { confirming = false; onDelete() },
            onDismiss = { confirming = false },
            message = deleteWarning,
            dismiss = stringResource(Res.string.cancel),
            danger = true,
        )
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)) {
        Column(Modifier.padding(top = PickleTheme.spacing.md)) {
            Text(text, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
            if (meta != null) Text(meta, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Row(Modifier.fillMaxWidth()) {
            if (confirmable) PickleButton(confirmLabel, onConfirm, kind = ButtonKind.Text, enabled = enabled)
            Spacer(Modifier.weight(1f))
            PickleButton(stringResource(Res.string.memories_delete), { confirming = true }, kind = ButtonKind.TextDanger, enabled = enabled)
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    }
}

/** 확인할 허락 예외와 멈춘 허락 예외. 둘 다 없으면 아무것도 그리지 않는다. */
@Composable
private fun MarkedRules(server: ProactiveServer, modifier: Modifier) {
    val scope = rememberCoroutineScope()
    var version by remember { mutableIntStateOf(0) }
    var found by remember { mutableStateOf(RulesResponse(emptyList())) }
    var saveFailed by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }

    LaunchedEffect(server, version) {
        (server.sessions.authorized { server.api.rules(it) } as? ApiResult.Ok)?.let { found = it.value }
    }

    fun act(call: suspend (String) -> ApiResult<Unit>) {
        if (busy) return
        busy = true
        saveFailed = false
        scope.launch {
            saveFailed = server.sessions.authorized(call) !is ApiResult.Ok
            busy = false
            version++
        }
    }

    val (marked, paused) = found
    if (marked.isEmpty() && paused.isEmpty()) return
    SecureScreen()

    @Composable
    fun section(title: StringResource, rules: List<MarkedRule>, confirmLabel: StringResource, onConfirm: suspend (String, String) -> ApiResult<Unit>) {
        if (rules.isEmpty()) return
        Text(
            stringResource(title),
            modifier = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
            style = MaterialTheme.typography.titleSmall,
            color = MaterialTheme.colorScheme.onSurface,
        )
        rules.forEach { rule ->
            key(rule.id) {
                ConfirmRow(
                    id = rule.id,
                    text = rule.text,
                    meta = null,
                    confirmable = rule.confirmable,
                    enabled = !busy,
                    deleteTitle = stringResource(Res.string.rules_delete_confirm),
                    deleteWarning = stringResource(Res.string.rules_delete_warning),
                    onConfirm = { act { onConfirm(it, rule.id) } },
                    onDelete = { act { server.api.deleteRule(it, rule.id) } },
                    confirmLabel = stringResource(confirmLabel),
                )
            }
        }
    }

    Column(modifier.verticalScroll(rememberScrollState())) {
        if (saveFailed) ErrorBox(stringResource(Res.string.memories_save_failed), Modifier.padding(PickleTheme.spacing.screenHorizontal))
        section(Res.string.rules_paused, paused, Res.string.rules_resume) { token, id -> server.api.resumeRule(token, id) }
        section(Res.string.rules_marked, marked, Res.string.memories_confirm) { token, id -> server.api.confirmRule(token, id) }
    }
}

@Composable
private fun sourceName(source: String): String = when (source) {
    "gmail" -> stringResource(Res.string.memories_source_gmail)
    "naver" -> stringResource(Res.string.memories_source_naver)
    "calendar" -> stringResource(Res.string.memories_source_calendar)
    else -> source
}

@Composable
private fun day(at: String): String {
    val pattern = stringResource(Res.string.memories_date_pattern)
    return runCatching { DateTimeFormatter.ofPattern(pattern).withZone(ZoneId.systemDefault()).format(Instant.parse(at)) }.getOrDefault("")
}

@Composable
private fun eventDay(date: String): String {
    val pattern = stringResource(Res.string.memories_date_pattern)
    return runCatching { DateTimeFormatter.ofPattern(pattern).format(LocalDate.parse(date)) }.getOrDefault("")
}

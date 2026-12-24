package kr.co.sandcorp.pickle.ui.proactive

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.key
import kr.co.sandcorp.pickle.protocol.MarkedRule
import kr.co.sandcorp.pickle.protocol.confirmRule
import kr.co.sandcorp.pickle.protocol.deleteRule
import kr.co.sandcorp.pickle.protocol.markedRules
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.ButtonKind
import kr.co.sandcorp.pickle.designsystem.EmptyView
import kr.co.sandcorp.pickle.designsystem.ErrorBox
import kr.co.sandcorp.pickle.designsystem.LoadFailed
import kr.co.sandcorp.pickle.designsystem.PickleButton
import kr.co.sandcorp.pickle.designsystem.PickleConfirmDialog
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Progress
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.designsystem.TopTabs
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.Memory
import kr.co.sandcorp.pickle.protocol.ProactiveServer
import kr.co.sandcorp.pickle.protocol.confirmMemory
import kr.co.sandcorp.pickle.protocol.deleteAllMemories
import kr.co.sandcorp.pickle.protocol.deleteMemory
import kr.co.sandcorp.pickle.protocol.memories
import kr.co.sandcorp.pickle.ui.SecureScreen

internal const val MEMORIES_READY = true

/** 「피클이 아는 것」: 「내가 알려 준 것」([facts])과 「메일·일정에서 알게 된 것」. 서버 기능이 꺼져 있으면 [facts] 만 있다. */
@Composable
internal fun KnownByPickle(factsEmpty: suspend () -> Boolean, facts: @Composable () -> Unit) {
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
            TopTabs(listOf(stringResource(R.string.memories_told), stringResource(R.string.memories_learned)), sub ?: 0, { sub = it })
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
            LoadFailed(stringResource(R.string.memories_load_failed), { version++ })
        } else {
            Box(Modifier.fillMaxSize(), Alignment.Center) { Progress() }
        }
        list.isEmpty() -> EmptyView(stringResource(R.string.memories_empty))
        else -> LazyColumn(Modifier.fillMaxSize()) {
            if (saveFailed) item { ErrorBox(stringResource(R.string.memories_save_failed), Modifier.padding(PickleTheme.spacing.screenHorizontal)) }
            items(list, key = { it.id }) { memory ->
                MemoryRow(memory, !busy, onConfirm = { act { server.api.confirmMemory(it, memory.id) } }) {
                    act { server.api.deleteMemory(it, memory.id) }
                }
            }
            item {
                PickleButton(stringResource(R.string.memories_delete_all), { deletingAll = true }, Modifier.fillMaxWidth(), ButtonKind.TextDanger, enabled = !busy)
            }
        }
    }
    if (deletingAll && !list.isNullOrEmpty()) {
        PickleConfirmDialog(
            title = stringResource(R.string.memories_delete_all_confirm, list.size),
            confirm = stringResource(R.string.memories_delete_all),
            onConfirm = {
                deletingAll = false
                act { server.api.deleteAllMemories(it) }
            },
            onDismiss = { deletingAll = false },
            message = stringResource(R.string.memories_delete_all_warning),
            dismiss = stringResource(R.string.cancel),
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
        meta = if (memory.confirmed) "$meta · ${stringResource(R.string.memories_confirmed)}" else meta,
        confirmable = !memory.confirmed,
        enabled = enabled,
        deleteTitle = stringResource(R.string.memories_delete_confirm),
        deleteWarning = stringResource(R.string.memories_delete_all_warning),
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
) {
    var confirming by rememberSaveable(id) { mutableStateOf(false) }
    if (confirming) {
        PickleConfirmDialog(
            title = deleteTitle,
            confirm = stringResource(R.string.memories_delete),
            onConfirm = { confirming = false; onDelete() },
            onDismiss = { confirming = false },
            message = deleteWarning,
            dismiss = stringResource(R.string.cancel),
            danger = true,
        )
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)) {
        Column(Modifier.padding(top = PickleTheme.spacing.md)) {
            Text(text, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
            if (meta != null) Text(meta, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Row(Modifier.fillMaxWidth()) {
            if (confirmable) PickleButton(stringResource(R.string.memories_confirm), onConfirm, kind = ButtonKind.Text, enabled = enabled)
            Spacer(Modifier.weight(1f))
            PickleButton(stringResource(R.string.memories_delete), { confirming = true }, kind = ButtonKind.TextDanger, enabled = enabled)
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    }
}

/** 확인할 허락 예외. 표시 있는 것이 없으면(옛 서버 포함) 아무것도 그리지 않는다. */
@Composable
private fun MarkedRules(server: ProactiveServer, modifier: Modifier) {
    val scope = rememberCoroutineScope()
    var version by remember { mutableIntStateOf(0) }
    var rules by remember { mutableStateOf<List<MarkedRule>>(emptyList()) }
    var saveFailed by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }

    LaunchedEffect(server, version) {
        (server.sessions.authorized { server.api.markedRules(it) } as? ApiResult.Ok)?.let { rules = it.value }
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

    if (rules.isEmpty()) return
    SecureScreen()
    Column(modifier.verticalScroll(rememberScrollState())) {
        Text(
            stringResource(R.string.rules_marked),
            modifier = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
            style = MaterialTheme.typography.titleSmall,
            color = MaterialTheme.colorScheme.onSurface,
        )
        if (saveFailed) ErrorBox(stringResource(R.string.memories_save_failed), Modifier.padding(PickleTheme.spacing.screenHorizontal))
        rules.forEach { rule ->
            key(rule.id) {
                ConfirmRow(
                    id = rule.id,
                    text = rule.text,
                    meta = null,
                    confirmable = rule.confirmable,
                    enabled = !busy,
                    deleteTitle = stringResource(R.string.rules_delete_confirm),
                    deleteWarning = stringResource(R.string.rules_delete_warning),
                    onConfirm = { act { server.api.confirmRule(it, rule.id) } },
                    onDelete = { act { server.api.deleteRule(it, rule.id) } },
                )
            }
        }
    }
}

@Composable
private fun sourceName(source: String): String = when (source) {
    "gmail" -> stringResource(R.string.memories_source_gmail)
    "naver" -> stringResource(R.string.memories_source_naver)
    "calendar" -> stringResource(R.string.memories_source_calendar)
    else -> source
}

@Composable
private fun day(at: String): String {
    val pattern = stringResource(R.string.memories_date_pattern)
    return runCatching { DateTimeFormatter.ofPattern(pattern).withZone(ZoneId.systemDefault()).format(Instant.parse(at)) }.getOrDefault("")
}

@Composable
private fun eventDay(date: String): String {
    val pattern = stringResource(R.string.memories_date_pattern)
    return runCatching { DateTimeFormatter.ofPattern(pattern).format(LocalDate.parse(date)) }.getOrDefault("")
}

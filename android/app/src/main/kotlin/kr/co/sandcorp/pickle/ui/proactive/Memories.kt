package kr.co.sandcorp.pickle.ui.proactive

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.semantics.Role
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.Memory
import kr.co.sandcorp.pickle.protocol.ProactiveServer
import kr.co.sandcorp.pickle.protocol.confirmMemory
import kr.co.sandcorp.pickle.protocol.deleteAllMemories
import kr.co.sandcorp.pickle.protocol.deleteMemory
import kr.co.sandcorp.pickle.protocol.memories
import kr.co.sandcorp.pickle.ui.SecureScreen
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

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
            Row(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xxl)) {
                listOf(R.string.memories_told, R.string.memories_learned).forEachIndexed { i, label ->
                    Text(
                        stringResource(label),
                        modifier = Modifier.heightIn(min = PickleTheme.sizes.touchTarget).clickable(role = Role.Tab) { sub = i }.padding(vertical = PickleTheme.spacing.md),
                        style = MaterialTheme.typography.titleSmall,
                        color = if ((sub ?: 0) == i) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        Box(Modifier.weight(1f)) { if (on && sub == 1 && server != null) LearnedMemories(server) else facts() }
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
            Column(Modifier.fillMaxSize(), Arrangement.Center, Alignment.CenterHorizontally) {
                Note(stringResource(R.string.memories_load_failed))
                TextButton(onClick = { version++ }) { Text(stringResource(R.string.memories_retry)) }
            }
        }
        list.isEmpty() -> ProactiveEmpty(R.string.memories_empty)
        else -> Column(Modifier.fillMaxSize()) {
            if (saveFailed) {
                Text(
                    stringResource(R.string.memories_save_failed),
                    modifier = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }
            LazyColumn(Modifier.weight(1f).fillMaxWidth()) {
                items(list, key = { it.id }) { memory ->
                    MemoryRow(memory, !busy, onConfirm = { act { server.api.confirmMemory(it, memory.id) } }) {
                        act { server.api.deleteMemory(it, memory.id) }
                    }
                }
            }
            TextButton(onClick = { deletingAll = true }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                Text(stringResource(R.string.memories_delete_all), color = MaterialTheme.colorScheme.error)
            }
        }
    }
    if (deletingAll) {
        AlertDialog(
            onDismissRequest = { deletingAll = false },
            title = { Text(stringResource(R.string.memories_delete_all_confirm)) },
            text = { Text(stringResource(R.string.memories_delete_all_warning)) },
            confirmButton = {
                TextButton(onClick = {
                    deletingAll = false
                    act { server.api.deleteAllMemories(it) }
                }) { Text(stringResource(R.string.memories_delete_all), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { deletingAll = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}

@Composable
private fun MemoryRow(memory: Memory, enabled: Boolean, onConfirm: () -> Unit, onDelete: () -> Unit) {
    var confirming by rememberSaveable(memory.id) { mutableStateOf(false) }
    if (confirming) {
        AlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text(stringResource(R.string.memories_delete_confirm)) },
            text = { Text(stringResource(R.string.memories_delete_all_warning)) },
            confirmButton = {
                TextButton(onClick = { confirming = false; onDelete() }) { Text(stringResource(R.string.memories_delete), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirming = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm)) {
        Text(memory.text, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) { Note("${sourceName(memory.source)} · ${memory.date?.let { eventDay(it) } ?: day(memory.observedAt)}") }
            if (memory.confirmed) {
                Note(stringResource(R.string.memories_confirmed))
            } else {
                TextButton(onClick = onConfirm, enabled = enabled) { Text(stringResource(R.string.memories_confirm)) }
            }
            TextButton(onClick = { confirming = true }, enabled = enabled) { Text(stringResource(R.string.memories_delete), color = MaterialTheme.colorScheme.error) }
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

@Composable
private fun Note(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

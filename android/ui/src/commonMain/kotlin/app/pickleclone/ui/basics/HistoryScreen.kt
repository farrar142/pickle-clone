package app.pickleclone.ui.basics

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import app.pickleclone.designsystem.EmptyView
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.HistoryItem
import app.pickleclone.protocol.PhoneCall
import app.pickleclone.protocol.history
import app.pickleclone.ui.BackHandler
import app.pickleclone.ui.SubPage
import app.pickleclone.ui.call.PhoneRecordScreen
import app.pickleclone.ui.call.phoneStatusLabel
import app.pickleclone.ui.localOf
import app.pickleclone.ui.monthDay
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.connect_retry
import app.pickleclone.ui.resources.history_empty
import app.pickleclone.ui.resources.history_failed
import app.pickleclone.ui.resources.history_title
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/** 진행 내역 여닫기. [isOpen] 이 바뀌면 목록을 다시 읽는다. */
class TaskNav(val open: (taskId: String, title: String) -> Unit = { _, _ -> }, val isOpen: Boolean = false)

val LocalTaskNav = compositionLocalOf { TaskNav() }

/** 「한 일」을 주는 서버에만 줄과 단추를 둔다. 못 닿았으면 알던 대로 둔다. */
@Composable
internal fun rememberHistoryServed(): Boolean {
    val server = LocalProactive.current.server
    var served by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(server) {
        if (server == null) return@LaunchedEffect
        when (server.sessions.authorized { server.api.history(it) }) {
            is ApiResult.Ok -> served = true
            is ApiResult.Failure -> served = false
            is ApiResult.NetworkError -> Unit
        }
    }
    return served
}

/** 「나의 피클 → 한 일」(명세 16 §5). */
@Composable
internal fun HistoryPage(onBack: () -> Unit) {
    val server = LocalProactive.current.server ?: return
    val nav = LocalTaskNav.current
    val scope = rememberCoroutineScope()
    var items by remember { mutableStateOf<List<HistoryItem>?>(null) }
    var next by remember { mutableStateOf<String?>(null) }
    var failed by remember { mutableStateOf(false) }
    var loadingMore by remember { mutableStateOf(false) }
    var version by remember { mutableIntStateOf(0) }
    var phone by rememberSaveable { mutableStateOf<String?>(null) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(server, version, nav.isOpen, phone == null, lifecycle) {
        if (nav.isOpen || phone != null) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            val r = server.sessions.authorized { server.api.history(it) }
            if (r is ApiResult.Ok) {
                val fresh = r.value.items
                // 더 불러 둔 뒤쪽 줄은 남긴다.
                val oldest = fresh.lastOrNull()?.at
                val ids = fresh.mapTo(HashSet()) { it.id }
                val rest = if (r.value.next == null || oldest == null) emptyList() else items.orEmpty().filter { it.at < oldest && it.id !in ids }
                items = fresh + rest
                if (rest.isEmpty()) next = r.value.next
            }
            failed = r !is ApiResult.Ok
        }
    }
    phone?.let { id ->
        BackHandler { phone = null }
        PhoneRecordScreen(id) { phone = null }
        return
    }
    fun more() {
        val cursor = next ?: return
        if (loadingMore) return
        loadingMore = true
        scope.launch {
            val r = server.sessions.authorized { server.api.history(it, cursor) }
            if (r is ApiResult.Ok) {
                items = items.orEmpty() + r.value.items
                next = r.value.next
            }
            failed = r !is ApiResult.Ok
            loadingMore = false
        }
    }
    SubPage(stringResource(Res.string.history_title), onBack) {
        val shown = items
        when {
            shown == null && failed -> LoadFailed(stringResource(Res.string.history_failed), { version++ })
            shown == null -> Box(Modifier.fillMaxSize(), Alignment.Center) { Progress() }
            shown.isEmpty() -> EmptyView(stringResource(Res.string.history_empty))
            else -> {
                val days = shown.groupBy { localOf(it.at)?.date?.monthDay().orEmpty() }
                LazyColumn(Modifier.fillMaxSize()) {
                    days.forEach { (day, rows) ->
                        item(key = "day-$day-${rows.first().id}") {
                            Text(day, Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        items(rows, key = { "${it.kind}-${it.id}" }) { row ->
                            val isPhone = row.kind == "phone"
                            val status = if (isPhone) {
                                phoneStatusLabel(PhoneCall(id = row.id, label = row.title, status = row.status, resultLabel = row.resultLabel))
                            } else {
                                taskStatusText(row.status)
                            }
                            ListRow(row.title, detail = status, onClick = { if (isPhone) phone = row.id else nav.open(row.id, row.title) })
                        }
                    }
                    if (failed || next != null) {
                        item(key = "more") {
                            // 끝에 닿으면 이어 읽는다. 실패했으면 눌러야 다시 읽는다.
                            if (!failed) LaunchedEffect(next) { more() }
                            Box(Modifier.fillMaxWidth(), Alignment.Center) {
                                if (failed) TextButton(onClick = { if (next != null) more() else version++ }) { Text(stringResource(Res.string.connect_retry)) } else Progress()
                            }
                        }
                    }
                }
            }
        }
    }
}

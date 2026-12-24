package kr.co.sandcorp.pickle.ui.call

import kr.co.sandcorp.pickle.designsystem.ButtonKind
import kr.co.sandcorp.pickle.designsystem.PickleButton
import kr.co.sandcorp.pickle.push.PushNotifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.onSubscription
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.ChatItem
import kr.co.sandcorp.pickle.protocol.PhoneCall
import kr.co.sandcorp.pickle.protocol.PhoneCallDetail
import kr.co.sandcorp.pickle.protocol.PhoneLine
import kr.co.sandcorp.pickle.protocol.ProactiveServer
import kr.co.sandcorp.pickle.protocol.ServerEvent
import kr.co.sandcorp.pickle.protocol.deletePhoneCall
import kr.co.sandcorp.pickle.protocol.editPhoneCall
import kr.co.sandcorp.pickle.protocol.endPhoneCall
import kr.co.sandcorp.pickle.protocol.phoneCallDetail
import kr.co.sandcorp.pickle.protocol.phoneCalls
import kr.co.sandcorp.pickle.ui.SubPage
import kr.co.sandcorp.pickle.ui.proactive.LocalProactive

private const val TITLE_MAX = 40
private val TIME = DateTimeFormatter.ofPattern("M월 d일 HH:mm", Locale.KOREAN)

/** 결과 말풍선의 「대화 보기」가 그 전화 기록을 연다. null 이면 단추가 없다. */
val LocalOpenPhoneRecord = compositionLocalOf<((String) -> Unit)?> { null }

/** 연습 전화의 결과 말풍선(`body.fromCall`) 아래 단추. */
@Composable
internal fun PhoneRecordLink(item: ChatItem) {
    val id = (item.body["fromCall"] as? JsonPrimitive)?.contentOrNull ?: return
    val open = LocalOpenPhoneRecord.current ?: return
    PickleButton(stringResource(R.string.phone_record_open), onClick = { open(id) }, kind = ButtonKind.Text)
}

/** [calls] 가 null 이면 아직 못 읽었다. */
internal class PhoneList(val calls: List<PhoneCall>?, val failed: Boolean, val reload: () -> Unit)

/** 이 전화(또는 [id] 가 null 이면 모든 전화)가 바뀔 때마다, 그리고 앞에 올 때 [load] 를 부른다. */
@Composable
private fun ReloadOnPhoneEvents(server: ProactiveServer, id: String?, version: Int, load: suspend () -> Unit) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(server, id, version, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            server.events
                .onSubscription { load() }
                .filter { it is ServerEvent.Proactive && it.type.startsWith("phone.") && (id == null || (it.payload["phoneCallId"] as? JsonPrimitive)?.contentOrNull == id) }
                .conflate()
                .collect { load() }
        }
    }
}

/** 「추가 대화」의 전화 줄. 통화가 꺼져 있으면 null(묻지도 않는다). */
@Composable
internal fun rememberPhoneList(): PhoneList? {
    val server = LocalProactive.current.server ?: return null
    if (!rememberCallsEnabled(online = true)) return null
    var calls by remember { mutableStateOf<List<PhoneCall>?>(null) }
    var failed by remember { mutableStateOf(false) }
    var version by remember { mutableIntStateOf(0) }
    ReloadOnPhoneEvents(server, null, version) {
        val r = server.sessions.authorized { server.api.phoneCalls(it) }
        if (r is ApiResult.Ok) calls = r.value
        failed = r !is ApiResult.Ok && calls == null
    }
    return PhoneList(calls, failed) { version++ }
}

internal fun LazyListScope.phoneRows(list: PhoneList, showArchived: Boolean, onToggleArchived: () -> Unit, onOpen: (String) -> Unit) {
    if (list.failed) {
        item(key = "phone-failed") {
            Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(stringResource(R.string.phone_records_failed), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                TextButton(onClick = list.reload) { Text(stringResource(R.string.connect_retry)) }
            }
        }
    }
    val (archived, shown) = list.calls.orEmpty().partition { it.archived }
    items(shown, key = { "phone-${it.id}" }) { PhoneRow(it, onOpen) }
    if (archived.isNotEmpty()) {
        item(key = "phone-archived") {
            TextButton(onClick = onToggleArchived, Modifier.padding(horizontal = PickleTheme.spacing.sm)) { Text(stringResource(R.string.phone_archived, archived.size)) }
        }
        if (showArchived) items(archived, key = { "phone-${it.id}" }) { PhoneRow(it, onOpen) }
    }
}

@Composable
private fun PhoneRow(call: PhoneCall, onOpen: (String) -> Unit) {
    Column(
        Modifier
            .fillMaxWidth()
            .heightIn(min = PickleTheme.sizes.touchTarget)
            .clickable(role = Role.Button) { onOpen(call.id) }
            .padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm), verticalAlignment = Alignment.CenterVertically) {
            if (call.practice) Text(stringResource(R.string.phone_practice), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            Text(call.name, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
        }
        val status = statusText(call.status)?.let { stringResource(it) }
        val time = runCatching { TIME.format(Instant.parse(call.calledAt ?: call.createdAt).atZone(ZoneId.systemDefault())) }.getOrNull()
        Text(listOfNotNull(status, time).joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

private val ENDED = setOf("completed", "no_answer", "declined", "failed")

private fun statusText(status: String): Int? = when (status) {
    "queued" -> R.string.phone_status_queued
    "calling" -> R.string.phone_status_calling
    "active", "waiting_owner" -> R.string.phone_status_active
    "completed" -> R.string.phone_status_completed
    "no_answer" -> R.string.phone_status_no_answer
    "declined" -> R.string.phone_status_declined
    "failed" -> R.string.phone_status_failed
    "cancelled" -> R.string.phone_status_cancelled
    else -> null
}

/** 전화 기록 하나. 통화 중이면 말이 실시간으로 붙는다. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun PhoneRecordScreen(id: String, onBack: () -> Unit) {
    val server = LocalProactive.current.server ?: return
    val scope = rememberCoroutineScope()
    var detail by remember(id) { mutableStateOf<PhoneCallDetail?>(null) }
    var failure by remember(id) { mutableStateOf<Int?>(null) }
    var actionFailed by remember(id) { mutableStateOf(false) }
    var version by remember(id) { mutableIntStateOf(0) }
    var busy by remember(id) { mutableStateOf(false) }
    var renaming by rememberSaveable(id) { mutableStateOf<String?>(null) }
    var deleting by rememberSaveable(id) { mutableStateOf(false) }
    ReloadOnPhoneEvents(server, id, version) {
        when (val r = server.sessions.authorized { server.api.phoneCallDetail(it, id) }) {
            is ApiResult.Ok -> {
                detail = r.value
                failure = null
            }
            is ApiResult.Failure -> if (r.status == 404) {
                detail = null
                failure = R.string.phone_gone
            } else {
                failure = R.string.phone_records_failed
            }
            is ApiResult.NetworkError -> failure = R.string.phone_records_failed
        }
    }
    fun run(then: () -> Unit = { version++ }, call: suspend (String) -> ApiResult<Unit>) {
        if (busy) return
        busy = true
        actionFailed = false
        scope.launch {
            if (server.sessions.authorized { call(it) } is ApiResult.Ok) then() else actionFailed = true
            busy = false
        }
    }
    val call = detail?.phoneCall
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val ended = call?.status in ENDED
    LaunchedEffect(id, ended, lifecycle) {
        if (ended) lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { PushNotifier(context).seenPhone(id) }
    }
    SubPage(call?.name.orEmpty(), onBack) {
        if (detail == null || call == null) {
            Box(Modifier.fillMaxSize(), Alignment.Center) {
                val text = failure
                if (text == null) {
                    CircularProgressIndicator()
                } else {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(stringResource(text), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (text != R.string.phone_gone) TextButton(onClick = { version++ }) { Text(stringResource(R.string.connect_retry)) }
                    }
                }
            }
            return@SubPage
        }
        val live = call.status == "calling" || call.status == "active" || call.status == "waiting_owner"
        Column(Modifier.fillMaxSize().padding(horizontal = PickleTheme.spacing.screenHorizontal)) {
            Row(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                if (call.practice) Text(stringResource(R.string.phone_practice_call), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                statusText(call.status)?.let { Text(stringResource(it), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            }
            val lines = detail?.lines.orEmpty()
            if (lines.isEmpty()) {
                Box(Modifier.weight(1f).fillMaxWidth(), Alignment.Center) {
                    Text(stringResource(R.string.phone_lines_empty), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            } else {
                // 새 말이 아래에 붙고 보이도록 아래부터 쌓는다.
                LazyColumn(Modifier.weight(1f).fillMaxWidth(), reverseLayout = true, verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md, Alignment.Top)) {
                    items(lines.asReversed(), key = { it.seq }) { LineBubble(it, call.label) }
                }
            }
            if (actionFailed) Text(stringResource(R.string.phone_request_failed), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                if (live) TextButton(onClick = { run { server.api.endPhoneCall(it, id) } }, enabled = !busy) { Text(stringResource(R.string.phone_hang_up), color = MaterialTheme.colorScheme.error) }
                if (call.status == "queued") TextButton(onClick = { run { server.api.endPhoneCall(it, id) } }, enabled = !busy) { Text(stringResource(R.string.phone_cancel_call)) }
                TextButton(onClick = { renaming = call.name }, enabled = !busy) { Text(stringResource(R.string.phone_rename)) }
                TextButton(onClick = { run { server.api.editPhoneCall(it, id, archived = !call.archived) } }, enabled = !busy) {
                    Text(stringResource(if (call.archived) R.string.phone_unarchive else R.string.phone_archive))
                }
                if (!live) TextButton(onClick = { deleting = true }, enabled = !busy) { Text(stringResource(R.string.phone_delete), color = MaterialTheme.colorScheme.error) }
            }
        }
    }
    renaming?.let { name ->
        AlertDialog(
            onDismissRequest = { renaming = null },
            text = { OutlinedTextField(name, { renaming = it.take(TITLE_MAX) }, label = { Text(stringResource(R.string.phone_rename_label)) }, singleLine = true) },
            confirmButton = {
                TextButton(onClick = {
                    renaming = null
                    run { server.api.editPhoneCall(it, id, title = name.trim()) }
                }) { Text(stringResource(R.string.phone_save)) }
            },
            dismissButton = { TextButton(onClick = { renaming = null }) { Text(stringResource(R.string.peer_dismiss)) } },
        )
    }
    if (deleting) {
        AlertDialog(
            onDismissRequest = { deleting = false },
            text = { Text(stringResource(R.string.phone_delete_confirm)) },
            confirmButton = {
                TextButton(onClick = {
                    deleting = false
                    run(then = onBack) { server.api.deletePhoneCall(it, id) }
                }) { Text(stringResource(R.string.phone_delete)) }
            },
            dismissButton = { TextButton(onClick = { deleting = false }) { Text(stringResource(R.string.peer_dismiss)) } },
        )
    }
}

@Composable
private fun LineBubble(line: PhoneLine, label: String) {
    val mine = line.speaker == "pickle"
    Column(Modifier.fillMaxWidth(), horizontalAlignment = if (mine) Alignment.End else Alignment.Start) {
        Text(if (mine) stringResource(R.string.peer_mine) else label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(
            line.text,
            modifier = Modifier
                .widthIn(max = PickleTheme.sizes.bubbleMaxWidth)
                .background(
                    if (mine) PickleTheme.colors.bubbleMine else PickleTheme.colors.bubbleAgent,
                    if (mine) PickleTheme.shapes.bubbleMine else PickleTheme.shapes.bubbleAgent,
                )
                .padding(horizontal = PickleTheme.spacing.lg, vertical = PickleTheme.spacing.md),
            style = MaterialTheme.typography.bodyMedium,
            color = if (mine) PickleTheme.colors.onBubbleMine else PickleTheme.colors.onBubbleAgent,
        )
    }
}

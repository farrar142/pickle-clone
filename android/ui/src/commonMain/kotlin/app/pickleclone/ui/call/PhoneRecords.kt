package app.pickleclone.ui.call

import androidx.compose.foundation.lazy.rememberLazyListState
import app.pickleclone.ui.foundLine
import app.pickleclone.ui.LocalFoundLine
import app.pickleclone.ui.resources.phone_records_title
import app.pickleclone.ui.resources.phone_records_empty
import app.pickleclone.ui.peer.LoadingOrFailed
import app.pickleclone.ui.peer.PeerPage
import app.pickleclone.ui.BackHandler
import app.pickleclone.ui.monthDayTime
import app.pickleclone.ui.localOf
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
import androidx.compose.material3.HorizontalDivider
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
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextDecoration
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.EmptyView
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiErrorBody
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.PhoneCall
import app.pickleclone.protocol.PhoneCallDetail
import app.pickleclone.protocol.PhoneLine
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.deletePhoneCall
import app.pickleclone.protocol.deletePhoneInbound
import app.pickleclone.protocol.editPhoneCall
import app.pickleclone.protocol.endPhoneCall
import app.pickleclone.protocol.phoneCallDetail
import app.pickleclone.protocol.phoneCalls
import app.pickleclone.ui.LocalNotifier
import app.pickleclone.ui.SubPage
import app.pickleclone.ui.peer.SeenRecords
import app.pickleclone.ui.peer.rememberSeenStore
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.connect_retry
import app.pickleclone.ui.resources.peer_mine
import app.pickleclone.ui.resources.phone_archive
import app.pickleclone.ui.resources.phone_archived
import app.pickleclone.ui.resources.phone_cancel_call
import app.pickleclone.ui.resources.phone_delete
import app.pickleclone.ui.resources.phone_delete_confirm
import app.pickleclone.ui.resources.phone_delete_message
import app.pickleclone.ui.resources.phone_dialog_cancel
import app.pickleclone.ui.resources.phone_gone
import app.pickleclone.ui.resources.phone_hang_up
import app.pickleclone.ui.resources.phone_inbound
import app.pickleclone.ui.resources.phone_inbound_call
import app.pickleclone.ui.resources.phone_lines_empty
import app.pickleclone.ui.resources.phone_practice
import app.pickleclone.ui.resources.phone_practice_call
import app.pickleclone.ui.resources.phone_number_typed
import app.pickleclone.ui.resources.phone_real_call
import app.pickleclone.ui.resources.phone_redial
import app.pickleclone.ui.resources.phone_redialed
import app.pickleclone.ui.resources.phone_scheduled_at
import app.pickleclone.ui.resources.phone_status_scheduled
import app.pickleclone.ui.resources.phone_status_waiting_owner
import app.pickleclone.protocol.PhoneInfo
import app.pickleclone.protocol.redialPhoneCall
import app.pickleclone.ui.resources.phone_record_open
import app.pickleclone.ui.resources.phone_records_failed
import app.pickleclone.ui.resources.phone_rename
import app.pickleclone.ui.resources.phone_rename_label
import app.pickleclone.ui.resources.phone_rename_title
import app.pickleclone.ui.resources.phone_request_failed
import app.pickleclone.ui.resources.phone_save
import app.pickleclone.ui.resources.phone_status_active
import app.pickleclone.ui.resources.phone_status_calling
import app.pickleclone.ui.resources.phone_status_cancelled
import app.pickleclone.ui.resources.phone_status_completed
import app.pickleclone.ui.resources.phone_status_declined
import app.pickleclone.ui.resources.phone_status_failed
import app.pickleclone.ui.resources.phone_status_no_answer
import app.pickleclone.ui.resources.phone_status_queued
import app.pickleclone.ui.resources.phone_status_ringing
import app.pickleclone.ui.resources.phone_unarchive
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.onSubscription
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

private const val TITLE_MAX = 40
private const val BLOCKED_NUMBER = "blocked_number"

/** 추가 대화와 검색에서 연 전화: 진행 중이면 보기만 한다. */
val LocalPhoneViewOnly = compositionLocalOf { false }

/** 결과 말풍선의 「대화 보기」가 그 전화 기록을 연다. null 이면 단추가 없다. */
val LocalOpenPhoneRecord = compositionLocalOf<((String) -> Unit)?> { null }

/** 연습 전화의 결과 말풍선(`body.fromCall`) 아래 단추. */
@Composable
fun PhoneRecordLink(item: ChatItem) {
    val id = (item.body["fromCall"] as? JsonPrimitive)?.contentOrNull ?: return
    val open = LocalOpenPhoneRecord.current ?: return
    PickleButton(stringResource(Res.string.phone_record_open), onClick = { open(id) }, kind = ButtonKind.Text)
}

/** [calls] 가 null 이면 아직 못 읽었다. */
internal class PhoneList(val calls: List<PhoneCall>?, val failed: Boolean, val reload: () -> Unit)

/** 이 전화(또는 [id] 가 null 이면 모든 전화)가 바뀔 때마다, 그리고 앞에 올 때 [load] 를 부른다. */
@Composable
internal fun ReloadOnPhoneEvents(server: ProactiveServer, id: String?, version: Int, load: suspend () -> Unit) {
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
                Text(stringResource(Res.string.phone_records_failed), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                TextButton(onClick = list.reload) { Text(stringResource(Res.string.connect_retry)) }
            }
        }
    }
    val (archived, shown) = list.calls.orEmpty().partition { it.archived }
    items(shown, key = { "phone-${it.id}" }) { PhoneRow(it, onOpen) }
    if (archived.isNotEmpty()) {
        item(key = "phone-archived") {
            TextButton(onClick = onToggleArchived, Modifier.padding(horizontal = PickleTheme.spacing.sm)) { Text(stringResource(Res.string.phone_archived, archived.size)) }
        }
        if (showArchived) items(archived, key = { "phone-${it.id}" }) { PhoneRow(it, onOpen) }
    }
}

/** 「나의 피클 → 전화 기록」. */
@Composable
internal fun PhoneRecordsPage(onBack: () -> Unit) {
    val phones = rememberPhoneList()
    var showArchived by rememberSaveable { mutableStateOf(false) }
    OrPhoneRecord(phones) { open ->
        PeerPage(stringResource(Res.string.phone_records_title), onBack) {
            when {
                phones == null || (phones.calls == null && !phones.failed) -> LoadingOrFailed(null, phones?.reload ?: {})
                !phones.failed && phones.calls.isNullOrEmpty() -> EmptyView(stringResource(Res.string.phone_records_empty))
                else -> LazyColumn(Modifier.fillMaxSize()) { phoneRows(phones, showArchived, { showArchived = !showArchived }, open) }
            }
        }
    }
}

/** 전화 하나를 열면 그 기록을, 아니면 [list] 를 그린다. */
@Composable
internal fun OrPhoneRecord(phones: PhoneList?, list: @Composable (open: (String) -> Unit) -> Unit) {
    var openPhone by rememberSaveable { mutableStateOf<String?>(null) }
    openPhone?.let { id ->
        // 이름·넣어두기는 서버가 이벤트를 안 보내므로 돌아올 때 다시 읽는다.
        val close = {
            openPhone = null
            phones?.reload?.invoke()
            Unit
        }
        BackHandler(onBack = close)
        PhoneRecordScreen(id, close)
        return
    }
    list { openPhone = it }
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
            val mark = if (call.inbound) Res.string.phone_inbound else if (call.practice) Res.string.phone_practice else null
            if (mark != null) Text(stringResource(mark), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            Text(call.name, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
        }
        val status = phoneStatusLabel(call)
        val time = localOf(call.scheduledAt.takeIf { call.status == "scheduled" } ?: call.calledAt ?: call.createdAt)?.monthDayTime()
        Text(listOfNotNull(status, time).joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** 목록과 채팅 카드에 적는 진행·결과. */
@Composable
internal fun phoneStatusLabel(call: PhoneCall): String? = call.resultLabel ?: statusText(call.status)?.let { stringResource(it) }

fun isLivePhone(status: String) = status == "calling" || status == "dialing" || status == "active" || status == "waiting_owner"

/** 걸고 있거나 걸기를 기다리는 전화를 멈추는 단추. 그 밖의 상태에는 없다. */
@Composable
internal fun PhoneStopButton(status: String, enabled: Boolean, onStop: () -> Unit) {
    if (isLivePhone(status)) PickleButton(stringResource(Res.string.phone_hang_up), onStop, kind = ButtonKind.TextDanger, enabled = enabled)
    if (status == "queued" || status == "scheduled") PickleButton(stringResource(Res.string.phone_cancel_call), onStop, kind = ButtonKind.Text, enabled = enabled)
}

private val ENDED = setOf("completed", "no_answer", "declined", "failed")
private val REDIALABLE = ENDED + "cancelled"

private fun statusText(status: String): StringResource? = when (status) {
    "scheduled" -> Res.string.phone_status_scheduled
    "queued" -> Res.string.phone_status_queued
    "calling" -> Res.string.phone_status_calling
    "dialing" -> Res.string.phone_status_ringing
    "active" -> Res.string.phone_status_active
    "waiting_owner" -> Res.string.phone_status_waiting_owner
    "completed" -> Res.string.phone_status_completed
    "no_answer" -> Res.string.phone_status_no_answer
    "declined" -> Res.string.phone_status_declined
    "failed" -> Res.string.phone_status_failed
    "cancelled" -> Res.string.phone_status_cancelled
    else -> null
}

/** 전화 기록 하나. 통화 중이면 말이 실시간으로 붙는다. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PhoneRecordScreen(id: String, onBack: () -> Unit) {
    val server = LocalProactive.current.server ?: return
    val scope = rememberCoroutineScope()
    var detail by remember(id) { mutableStateOf<PhoneCallDetail?>(null) }
    var failure by remember(id) { mutableStateOf<StringResource?>(null) }
    var actionFailed by remember(id) { mutableStateOf(false) }
    var version by remember(id) { mutableIntStateOf(0) }
    var busy by remember(id) { mutableStateOf(false) }
    var redialed by remember(id) { mutableStateOf(false) }
    // 「다시 걸기」를 거절하며 서버가 준 까닭.
    var refused by remember(id) { mutableStateOf<ApiErrorBody?>(null) }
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
                failure = Res.string.phone_gone
            } else {
                failure = Res.string.phone_records_failed
            }
            is ApiResult.NetworkError -> failure = Res.string.phone_records_failed
        }
    }
    fun run(then: () -> Unit = { version++ }, onRefused: ((ApiErrorBody) -> Unit)? = null, call: suspend (String) -> ApiResult<Unit>) {
        if (busy) return
        busy = true
        actionFailed = false
        refused = null
        scope.launch {
            val result = server.sessions.authorized { call(it) }
            val error = (result as? ApiResult.Failure)?.error?.takeIf { it.message.isNotBlank() }
            when {
                result is ApiResult.Ok -> then()
                onRefused != null && error != null -> onRefused(error)
                else -> actionFailed = true
            }
            busy = false
        }
    }
    val call = detail?.phoneCall
    val seen = rememberSeenStore()
    val notifier = LocalNotifier.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val ended = call?.status in ENDED
    LaunchedEffect(id, ended, lifecycle) {
        if (ended) lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            SeenRecords.add(seen, listOf(id))
            notifier.seenPhone(id)
        }
    }
    SubPage(call?.name.orEmpty(), onBack) {
        if (detail == null || call == null) {
            val text = failure
            if (text == null) {
                Box(Modifier.fillMaxSize(), Alignment.Center) { Progress() }
            } else {
                LoadFailed(stringResource(text), if (text == Res.string.phone_gone) null else ({ version++ }))
            }
            return@SubPage
        }
        val live = isLivePhone(call.status)
        Column(Modifier.fillMaxSize()) {
            val side = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)
            FlowRow(side.fillMaxWidth().padding(vertical = PickleTheme.spacing.sm), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(stringResource(if (call.inbound) Res.string.phone_inbound_call else if (call.practice) Res.string.phone_practice_call else Res.string.phone_real_call), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                // 거절은 통화 중이라 못 받은 것과 갈라 서버가 적은 말을 쓴다.
                (call.resultLabel.takeIf { call.status == "declined" } ?: statusText(call.status)?.let { stringResource(it) })?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            }
            val lines = detail?.lines.orEmpty()
            val found = LocalFoundLine.current
            val list = rememberLazyListState()
            LaunchedEffect(found, lines.size) {
                val at = lines.indexOfFirst { it.seq == found }
                // 실제 전화는 맨 위가 번호·결과이고, 연습 전화는 아래부터 쌓는다.
                if (at >= 0) list.scrollToItem(if (call.practice) lines.lastIndex - at else at + 1)
            }
            if (!call.practice) {
                // 번호·조건·결과가 위, 주고받은 말이 그 아래. 한 목록이라 작은 화면에서도 다 밀어 볼 수 있다.
                LazyColumn(side.weight(1f).fillMaxWidth(), state = list, verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
                    item(key = "info") { RealCallInfo(call, detail?.rows.orEmpty()) }
                    items(lines, key = { it.seq }) { LineBubble(it, call.label, it.seq == found) }
                }
            } else if (lines.isEmpty()) {
                EmptyView(stringResource(Res.string.phone_lines_empty), Modifier.weight(1f))
            } else {
                // 새 말이 아래에 붙고 보이도록 아래부터 쌓는다.
                LazyColumn(side.weight(1f).fillMaxWidth(), state = list, reverseLayout = true, verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md, Alignment.Top)) {
                    items(lines.asReversed(), key = { it.seq }) { LineBubble(it, call.label, it.seq == found) }
                }
            }
            if (actionFailed) ErrorBox(stringResource(Res.string.phone_request_failed), side)
            val blocked = detail?.redialBlocked ?: refused?.takeIf { it.code == BLOCKED_NUMBER }?.message
            (blocked ?: refused?.message)?.let { ErrorBox(it, side) }
            if (redialed) Text(stringResource(Res.string.phone_redialed), side, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (live && LocalPhoneViewOnly.current) return@Column
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            // 대화 자리를 넓게 두려고 한 줄에 모은다(큰 글씨에서만 넘어간다).
            FlowRow(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.xs), horizontalArrangement = Arrangement.SpaceEvenly) {
                PhoneStopButton(call.status, !busy) { run { server.api.endPhoneCall(it, id) } }
                if (!call.inbound && call.status in REDIALABLE && blocked == null) {
                    PickleButton(stringResource(Res.string.phone_redial), { run(then = { redialed = true }, onRefused = { refused = it }) { server.api.redialPhoneCall(it, id) } }, kind = ButtonKind.Text, enabled = !busy && !redialed)
                }
                if (!call.inbound) {
                    PickleButton(stringResource(Res.string.phone_rename), { renaming = call.name }, kind = ButtonKind.Text, enabled = !busy)
                    PickleButton(
                        stringResource(if (call.archived) Res.string.phone_unarchive else Res.string.phone_archive),
                        { run { server.api.editPhoneCall(it, id, archived = !call.archived) } },
                        kind = ButtonKind.Text,
                        enabled = !busy,
                    )
                }
                if (!live) PickleButton(stringResource(Res.string.phone_delete), { deleting = true }, kind = ButtonKind.TextDanger, enabled = !busy)
            }
        }
    }
    renaming?.let { name ->
        PickleConfirmDialog(
            title = stringResource(Res.string.phone_rename_title),
            confirm = stringResource(Res.string.phone_save),
            onConfirm = {
                renaming = null
                run { server.api.editPhoneCall(it, id, title = name.trim()) }
            },
            onDismiss = { renaming = null },
            dismiss = stringResource(Res.string.phone_dialog_cancel),
        ) {
            PickleField(name, { renaming = it.take(TITLE_MAX) }, stringResource(Res.string.phone_rename_label))
        }
    }
    if (deleting) {
        PickleConfirmDialog(
            title = stringResource(Res.string.phone_delete_confirm, call?.name.orEmpty()),
            confirm = stringResource(Res.string.phone_delete),
            onConfirm = {
                deleting = false
                run(then = onBack) { if (call?.inbound == true) server.api.deletePhoneInbound(it, id) else server.api.deletePhoneCall(it, id) }
            },
            onDismiss = { deleting = false },
            message = stringResource(Res.string.phone_delete_message),
            dismiss = stringResource(Res.string.phone_dialog_cancel),
            danger = true,
        )
    }
}

/** 실제 전화의 번호·출처·예약 시각·조건·결과. */
@Composable
private fun RealCallInfo(call: PhoneCall, rows: List<PhoneInfo>) {
    val links = LocalUriHandler.current
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        call.number?.let { Text(it, style = MaterialTheme.typography.titleLarge, softWrap = false, maxLines = 1) }
        val source = call.source
        val url = source?.url?.takeIf { it.startsWith("https://") || it.startsWith("http://") }
        if (source != null && url != null) {
            Column(Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget).clickable { runCatching { links.openUri(url) } }) {
                Text(source.title ?: url, style = MaterialTheme.typography.bodyMedium.copy(textDecoration = TextDecoration.Underline), color = MaterialTheme.colorScheme.primary)
                Text(url, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        } else if (source?.kind == "user") {
            Text(stringResource(Res.string.phone_number_typed), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        } else if (source?.kind == "phonebook") {
            source.title?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        if (call.status == "scheduled") localOf(call.scheduledAt.orEmpty())?.let {
            Text(stringResource(Res.string.phone_scheduled_at, it.monthDayTime()), style = MaterialTheme.typography.bodyLarge)
        }
        rows.forEach { row ->
            Column(Modifier.fillMaxWidth()) {
                Text(row.label, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(row.value, style = MaterialTheme.typography.bodyLarge)
            }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    }
}

@Composable
private fun LineBubble(line: PhoneLine, label: String, found: Boolean) {
    val mine = line.speaker == "pickle"
    Column(Modifier.fillMaxWidth().foundLine(found), horizontalAlignment = if (mine) Alignment.End else Alignment.Start) {
        Text(if (mine) stringResource(Res.string.peer_mine) else label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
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

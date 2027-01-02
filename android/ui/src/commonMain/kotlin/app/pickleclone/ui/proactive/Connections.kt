package app.pickleclone.ui.proactive

import androidx.compose.runtime.key
import app.pickleclone.designsystem.PickleField
import app.pickleclone.protocol.McpServer
import app.pickleclone.protocol.features
import app.pickleclone.ui.resources.connect_reads_microsoft
import app.pickleclone.ui.resources.mcp_user_add
import app.pickleclone.ui.resources.mcp_user_say
import app.pickleclone.ui.resources.connect_search
import app.pickleclone.ui.resources.mcp_user_connect_say
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.PlainTooltip
import androidx.compose.material3.TooltipAnchorPosition
import androidx.compose.material3.TooltipBox
import androidx.compose.material3.TooltipDefaults
import androidx.compose.material3.rememberTooltipState
import app.pickleclone.protocol.requestConnection
import app.pickleclone.protocol.setPeerShare
import app.pickleclone.ui.resources.connect_request
import app.pickleclone.ui.resources.connect_requested
import app.pickleclone.ui.resources.peer_share_by_level
import app.pickleclone.ui.resources.peer_share_hint
import app.pickleclone.ui.resources.peer_share_label
import app.pickleclone.ui.resources.peer_share_never
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import app.pickleclone.designsystem.AddButton
import app.pickleclone.designsystem.Chevron
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.InitialAvatar
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.ResultKind
import app.pickleclone.designsystem.ResultLine
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.SwitchRow
import app.pickleclone.designsystem.SystemTextSize
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ConnectRequest
import app.pickleclone.protocol.Connection
import app.pickleclone.protocol.Connections
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.cancelSync
import app.pickleclone.protocol.connections
import app.pickleclone.protocol.disconnect
import app.pickleclone.protocol.setActionMode
import app.pickleclone.protocol.switchConnection
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.connect_access_off
import app.pickleclone.ui.resources.connect_access_on
import app.pickleclone.ui.resources.connect_add
import app.pickleclone.ui.resources.connect_again
import app.pickleclone.ui.resources.connect_calendar
import app.pickleclone.ui.resources.connect_change_failed
import app.pickleclone.ui.resources.connect_consent_title
import app.pickleclone.ui.resources.connect_delete_memories
import app.pickleclone.ui.resources.connect_memories_where
import app.pickleclone.ui.resources.connect_delete_memories_warning
import app.pickleclone.ui.resources.connect_disconnect
import app.pickleclone.ui.resources.connect_disconnect_chat_stays
import app.pickleclone.ui.resources.connect_disconnect_confirm
import app.pickleclone.ui.resources.connect_halted
import app.pickleclone.ui.resources.connect_drive
import app.pickleclone.ui.resources.connect_mail
import app.pickleclone.ui.resources.connect_not_granted
import app.pickleclone.ui.resources.connect_read_stopped
import app.pickleclone.ui.resources.connect_reading
import app.pickleclone.ui.resources.connect_reads_google
import app.pickleclone.ui.resources.connect_reads_naver
import app.pickleclone.ui.resources.connect_reconnect_calendar
import app.pickleclone.ui.resources.connect_reconnect_drive
import app.pickleclone.ui.resources.connect_reconnect_mail
import app.pickleclone.ui.resources.connect_reconnect_stopped
import app.pickleclone.ui.resources.connect_row_naver
import app.pickleclone.ui.resources.connect_status_connected
import app.pickleclone.ui.resources.connect_status_disconnecting
import app.pickleclone.ui.resources.connect_status_reconnect
import app.pickleclone.ui.resources.connect_stop_reading
import app.pickleclone.ui.resources.connect_title
import app.pickleclone.ui.resources.connect_disconnect_all_confirm
import app.pickleclone.ui.resources.connections_empty
import app.pickleclone.vault.Vault
import app.pickleclone.vault.VaultError
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

internal const val CONNECTIONS_READY = true

/** 「연결된 앱 및 서비스」의 `editing` 값이 이것으로 시작하면 연결의 하위 화면이다. */
const val CONNECT_PAGE = "connect:"

internal fun consentPage(provider: String, connectionId: String? = null, account: String? = null) =
    "$CONNECT_PAGE$provider:${connectionId.orEmpty()}" + account?.let { ":$it" }.orEmpty()

/** 연결 화면의 목록: 검색 칸 아래에 「연결」과 MCP 서버의 두 구획(명세 23 §2). 검색은 두 구획의 줄을 함께 거른다. */
@Composable
fun ConnectList(vault: Vault, connections: Boolean = true, naverReady: Boolean = NAVER_CONNECT_READY, onOpen: (String?) -> Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    var mcp by remember { mutableStateOf<List<McpServer>>(emptyList()) }
    Column(Modifier.fillMaxWidth()) {
        if (connections) ConnectSection(vault, naverReady, mcp, query, { query = it }, onOpen)
        McpSection(vault, if (connections) query else "") { mcp = it }
    }
}

/** 새 연결을 시작하는 줄. [category] 는 갈래(#1486)가 얹힐 자리다. */
internal data class ConnectRow(val name: String, val detail: String, val open: () -> Unit, val category: String? = null)

internal fun String.found(query: String) = contains(query.trim(), ignoreCase = true)

/**
 * 「연결된 앱 및 서비스」 위쪽의 검색 칸과 「연결」(#470). [onOpen] 에 [CONNECT_PAGE] 로 시작하는 값을 주면 [ConnectPage] 가 열린다.
 * [mcp] 는 아래 구획의 서버다. 연결 기능이 꺼져 있고 서버도 없으면 아무것도 그리지 않는다.
 */
@Composable
fun ConnectSection(
    vault: Vault,
    naverReady: Boolean = NAVER_CONNECT_READY,
    mcp: List<McpServer> = emptyList(),
    query: String = "",
    onQuery: (String) -> Unit = {},
    onOpen: (String?) -> Unit,
) {
    val server = LocalProactive.current.server ?: return
    var attempt by remember { mutableIntStateOf(0) }
    var data by remember { mutableStateOf<Connections?>(null) }
    var accessOff by remember { mutableStateOf(false) }
    LaunchedEffect(server) {
        server.events.collect { if (it.type == "connection.updated" || it.type == "connection.failed") attempt++ }
    }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { attempt++ }
    LaunchedEffect(attempt) {
        (server.sessions.authorized { server.api.connections(it) } as? ApiResult.Ok)?.let { data = it.value }
        accessOff = data?.connections?.isNotEmpty() == true && vault.accessOff()
    }
    var userServers by remember { mutableStateOf(false) }
    var requests by remember { mutableStateOf(false) }
    LaunchedEffect(server) {
        (server.sessions.authorized { server.api.features(it) } as? ApiResult.Ok)?.let {
            userServers = it.value.mcpUserServers
            requests = it.value.connectRequests
        }
    }
    val shown = data?.takeIf { it.available.isNotEmpty() || it.connections.isNotEmpty() || userServers || requests }
    if (shown == null && mcp.isEmpty()) return

    val scope = rememberCoroutineScope()
    var turningOn by remember { mutableStateOf(false) }
    val side = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm)
    val wanted = query.trim()

    Column(Modifier.fillMaxWidth()) {
        PickleField(query, onQuery, stringResource(Res.string.connect_search), side)
        if (shown == null) return@Column
        SectionTitle(stringResource(Res.string.connect_title))
        if (accessOff) {
            Column(side, Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                ErrorBox(stringResource(Res.string.connect_access_off))
                PickleButton(
                    stringResource(Res.string.connect_access_on),
                    {
                        turningOn = true
                        scope.launch {
                            if (vault.turnOn() == VaultError.NoKey) vault.openSetup()
                            turningOn = false
                            attempt++
                        }
                    },
                    Modifier.fillMaxWidth(),
                    ButtonKind.Outline,
                    !turningOn,
                )
            }
        }
        if (wanted.isEmpty() && shown.connections.isEmpty() && mcp.none { it.status != "none" }) {
            Text(stringResource(Res.string.connections_empty), side, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        val connections = shown.connections.filter { providerLabel(it.provider).found(wanted) || it.accountEmail.found(wanted) }
        for (connection in connections) {
            key(connection.id) {
                ConnectionRow(server, connection, shown.connections.filter { it.provider == connection.provider }.map { it.id }, naverReady, onReconnect = { onOpen(consentPage(connection.provider, connection.id, connection.accountEmail)) }) { attempt++ }
            }
        }
        val rows = newConnectRows(shown.available, naverReady, onOpen).filter { it.name.found(wanted) }
        for (row in rows) NewConnectRow(row)
        val say = LocalSayInChat.current.takeIf { userServers }
        if (wanted.isNotEmpty() && connections.isEmpty() && rows.isEmpty() && mcp.none { it.name.found(wanted) }) {
            if (say != null) {
                val words = stringResource(Res.string.mcp_user_say, wanted)
                ListRow(stringResource(Res.string.mcp_user_add, wanted), onClick = { say(words) })
            }
            if (requests) RequestRow(server, wanted)
        }
        if (say != null) {
            val words = stringResource(Res.string.mcp_user_connect_say)
            Box(Modifier.fillMaxWidth()) { AddButton(stringResource(Res.string.connect_add), { say(words) }) }
        }
    }
}

/** 서버가 주는 기본 연결 가운데 앱에 연결 화면이 있는 것. */
internal fun offeredProviders(available: List<String>, naverReady: Boolean): List<String> =
    available.filter { it == ConnectRequest.GOOGLE || it == ConnectRequest.MICROSOFT || (naverReady && it == ConnectRequest.NAVER) }

/** 새 연결 줄. 이미 연결한 곳도 둔다: 계정을 하나 더 연결한다. */
@Composable
internal fun newConnectRows(available: List<String>, naverReady: Boolean, onOpen: (String) -> Unit): List<ConnectRow> =
    offeredProviders(available, naverReady)
        .map { provider ->
            val detail = when (provider) {
                ConnectRequest.GOOGLE -> Res.string.connect_reads_google
                ConnectRequest.MICROSOFT -> Res.string.connect_reads_microsoft
                else -> Res.string.connect_reads_naver
            }
            ConnectRow(providerLabel(provider), stringResource(detail), { onOpen(consentPage(provider)) })
        }

@Composable
internal fun NewConnectRow(row: ConnectRow) {
    ListRow(
        row.name,
        detail = row.detail,
        onClick = row.open,
        leading = { InitialAvatar(row.name, Modifier.clearAndSetSemantics {}, photo = false) },
        trailing = { Chevron() },
    )
}

@Composable
internal fun providerLabel(provider: String): String =
    stringResource(if (provider == ConnectRequest.NAVER) Res.string.connect_row_naver else providerName(provider))

/** 목록에 없는 서비스의 연결을 부탁하는 줄. */
@Composable
internal fun RequestRow(server: ProactiveServer, wanted: String) {
    val scope = rememberCoroutineScope()
    var asked by remember { mutableStateOf<String?>(null) }
    var failed by remember(wanted) { mutableStateOf(false) }
    if (asked == wanted) {
        Note(stringResource(Res.string.connect_requested, wanted), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal))
    } else {
        ListRow(stringResource(Res.string.connect_request, wanted), onClick = {
            scope.launch {
                failed = server.sessions.authorized { server.api.requestConnection(it, wanted) } !is ApiResult.Ok
                if (!failed) asked = wanted
            }
        })
    }
    if (failed) ErrorBox(stringResource(Res.string.connect_change_failed), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal))
}

private fun pageProvider(page: String): String = page.removePrefix(CONNECT_PAGE).substringBefore(':')

/** [ConnectPage] 의 머리 제목(「구글 연결」). */
@Composable
fun connectPageTitle(page: String): String = stringResource(Res.string.connect_consent_title, stringResource(providerName(pageProvider(page))))

@Composable
internal fun ConnectPage(vault: Vault, page: String, onOpen: (String?) -> Unit) {
    val provider = pageProvider(page)
    val parts = page.removePrefix(CONNECT_PAGE).split(':', limit = 3)
    val request = ConnectRequest(provider, parts.getOrNull(1)?.ifEmpty { null }, account = parts.getOrNull(2)?.ifEmpty { null })
    if (provider == ConnectRequest.NAVER) NaverConnect(vault, request) { onOpen(null) } else ConnectConsent(vault, request) { onOpen(null) }
}

@Composable
internal fun ConnectionRow(server: ProactiveServer, connection: Connection, sameService: List<String>, naverReady: Boolean, onReconnect: () -> Unit, onChanged: () -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var confirming by remember { mutableStateOf(false) }
    // 서버가 「허용하지 않음」을 알려 주지 않으면 켜 보고 안다.
    var refused by remember(connection.id, connection.status) { mutableStateOf(emptySet<StringResource>()) }
    val active = connection.status != "disconnecting"

    fun run(onRefused: () -> Unit = {}, call: suspend (String) -> ApiResult<Unit>) {
        if (busy) return
        busy = true
        failed = false
        scope.launch {
            val result = server.sessions.authorized(call)
            if (result is ApiResult.Failure && result.error?.code == "not_granted") onRefused() else failed = result !is ApiResult.Ok
            busy = false
            onChanged()
        }
    }

    val side = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.xs)
    val reconnect = connection.status == "reconnect"

    Column(Modifier.fillMaxWidth().padding(top = PickleTheme.spacing.sm)) {
        Text(connection.accountEmail, side, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
        val status = when (connection.status) {
            "reconnect" -> Res.string.connect_status_reconnect
            "disconnecting" -> Res.string.connect_status_disconnecting
            else -> Res.string.connect_status_connected
        }
        val line = "${stringResource(providerName(connection.provider))} · ${stringResource(status)}"
        if (reconnect) ResultLine(ResultKind.Failed, line, side) else Note(line, side)
        if (!active) return@Column
        connection.sync?.let { sync ->
            // 읽을 것을 세기 전이거나 없으면(0/0) 보이지 않는다.
            if (sync.total > 0 && (sync.status == "queued" || sync.status == "reading")) {
                Note(stringResource(Res.string.connect_reading, sync.done, sync.total), side)
                PickleButton(
                    stringResource(Res.string.connect_stop_reading),
                    { run { server.api.cancelSync(it, connection.id) } },
                    Modifier.padding(horizontal = PickleTheme.spacing.xs),
                    ButtonKind.Text,
                    !busy,
                )
            } else if (sync.status == "stopped" && !reconnect) {
                Note(stringResource(Res.string.connect_read_stopped), side)
            }
        }
        val naver = connection.provider == ConnectRequest.NAVER
        // 네이버는 메일만 있다.
        val sides = listOfNotNull(
            Triple(Res.string.connect_mail, connection.mailOn, connection.granted?.mail),
            if (naver) null else Triple(Res.string.connect_calendar, connection.calendarOn, connection.granted?.calendar),
            // 드라이브를 켠 서버만 값을 준다.
            connection.granted?.drive?.let { Triple(Res.string.connect_drive, connection.driveOn, it) },
        )
        val denied = sides.filter { (label, _, granted) -> granted == false || label in refused }.map { it.first }
        val again = (reconnect || denied.isNotEmpty()) && (!naver || naverReady)
        if (reconnect) {
            val why = when {
                Res.string.connect_calendar in denied -> Res.string.connect_reconnect_calendar
                Res.string.connect_mail in denied -> Res.string.connect_reconnect_mail
                Res.string.connect_drive in denied -> Res.string.connect_reconnect_drive
                else -> Res.string.connect_reconnect_stopped
            }
            ErrorBox(stringResource(why), side)
        }
        if (again && reconnect) PickleButton(stringResource(Res.string.connect_again), onReconnect, side)
        for ((label, on, _) in sides) {
            val name = stringResource(label)
            val note = if (label in denied) stringResource(Res.string.connect_not_granted, name) else null
            if (reconnect) {
                // 다시 연결하기 전에는 켜고 끌 수 없다.
                ListRow(name, detail = note, enabled = false, trailing = {
                    Note(stringResource(Res.string.connect_halted))
                    Switch(checked = false, onCheckedChange = null, enabled = false)
                })
            } else {
                SwitchRow(
                    name,
                    on && note == null,
                    { next ->
                        run(onRefused = { refused = refused + label }) {
                            when (label) {
                                Res.string.connect_mail -> server.api.switchConnection(it, connection.id, mailOn = next)
                                Res.string.connect_drive -> server.api.switchConnection(it, connection.id, driveOn = next)
                                else -> server.api.switchConnection(it, connection.id, calendarOn = next)
                            }
                        }
                    },
                    detail = note,
                    enabled = !busy && note == null,
                )
            }
        }
        // 옛 서버는 공개 범위를 주지 않는다.
        connection.peerShare?.let { share ->
            PeerShareRow(share, !busy, side) { next -> run { server.api.setPeerShare(it, connection.id, next) } }
        }
        // 옛 서버는 동작별 설정을 주지 않는다.
        val actions = (if (connection.mailOn && !naver) MAIL_ACTION_MODES else emptyList()) + (if (connection.calendarOn) CALENDAR_ACTIONS else emptyList()) + (if (connection.driveOn) DRIVE_ACTIONS else emptyList())
        connection.actions?.takeIf { actions.isNotEmpty() && !reconnect }?.let { modes ->
            ActionModeRows(modes, actions, !busy, side) { action, mode -> run { server.api.setActionMode(it, connection.id, action, mode) } }
        }
        if (failed) ErrorBox(stringResource(Res.string.connect_change_failed), side)
        if (again && !reconnect) PickleButton(stringResource(Res.string.connect_again), onReconnect, side)
        PickleButton(
            stringResource(Res.string.connect_disconnect),
            { confirming = true },
            Modifier.align(Alignment.CenterHorizontally),
            ButtonKind.TextDanger,
            !busy,
        )
    }

    if (confirming) {
        var deleteMemories by remember { mutableStateOf(false) }
        PickleConfirmDialog(
            title = if (sameService.size > 1) stringResource(Res.string.connect_disconnect_all_confirm, stringResource(providerName(connection.provider)), sameService.size) else stringResource(Res.string.connect_disconnect_confirm, connection.accountEmail),
            message = stringResource(Res.string.connect_disconnect_chat_stays),
            dismiss = stringResource(Res.string.cancel),
            confirm = stringResource(Res.string.connect_disconnect),
            danger = true,
            onDismiss = { confirming = false },
            onConfirm = {
                confirming = false
                val delete = deleteMemories
                // 같은 서비스의 계정은 함께 끊는다. 함께 끊지 않는 서버도 있어 하나씩 부른다.
                run { token ->
                    var last = server.api.disconnect(token, connection.id, delete)
                    for (id in sameService - connection.id) {
                        if (last !is ApiResult.Ok) break
                        // 함께 끊는 서버는 그사이 이 계정을 지웠을 수 있다.
                        last = server.api.disconnect(token, id, delete).let { r -> if (r is ApiResult.Failure && r.status == 404) last else r }
                    }
                    last
                }
            },
        ) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget).toggleable(value = deleteMemories, role = Role.Checkbox) { deleteMemories = it },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
            ) {
                Checkbox(checked = deleteMemories, onCheckedChange = null)
                Text(stringResource(Res.string.connect_delete_memories), style = MaterialTheme.typography.bodyLarge)
            }
            Text(stringResource(Res.string.connect_memories_where), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (deleteMemories) ErrorBox(stringResource(Res.string.connect_delete_memories_warning))
        }
    }
}

/** 이 연결에서 기억한 것을 상대에게 말할지(명세 18 §8). 라벨을 누르면 툴팁이 뜬다. */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun PeerShareRow(share: String, enabled: Boolean, modifier: Modifier, hintText: StringResource = Res.string.peer_share_hint, onPick: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    val hint = rememberTooltipState(isPersistent = true)
    Column(modifier) {
        TooltipBox(
            positionProvider = TooltipDefaults.rememberTooltipPositionProvider(TooltipAnchorPosition.Above),
            tooltip = { PlainTooltip { SystemTextSize { Text(stringResource(hintText)) } } },
            state = hint,
        ) {
            Box(Modifier.heightIn(min = PickleTheme.sizes.touchTarget).clickable { scope.launch { hint.show() } }, Alignment.CenterStart) {
                Text("${stringResource(Res.string.peer_share_label)} ⓘ", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
            }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            for ((value, label) in listOf("never" to Res.string.peer_share_never, "by_level" to Res.string.peer_share_by_level)) {
                FilterChip(selected = share == value, onClick = { if (share != value) onPick(value) }, label = { Text(stringResource(label)) }, enabled = enabled)
            }
        }
    }
}

@Composable
private fun Note(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

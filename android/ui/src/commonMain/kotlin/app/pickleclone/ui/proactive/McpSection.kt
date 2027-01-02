package app.pickleclone.ui.proactive

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.SwitchRow
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ConnectStart
import app.pickleclone.protocol.McpAllowedTool
import app.pickleclone.protocol.McpServer
import app.pickleclone.protocol.connectMcp
import app.pickleclone.protocol.connectUserMcp
import app.pickleclone.protocol.disconnectMcp
import app.pickleclone.protocol.mcpServers
import app.pickleclone.protocol.setMcpAllowed
import app.pickleclone.protocol.setMcpPeerShare
import app.pickleclone.ui.SecureField
import app.pickleclone.ui.rememberOpenLink
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.mcp_connect
import app.pickleclone.ui.resources.mcp_connected
import app.pickleclone.ui.resources.mcp_disconnect
import app.pickleclone.ui.resources.mcp_disconnect_confirm
import app.pickleclone.ui.resources.mcp_disconnect_failed
import app.pickleclone.ui.resources.mcp_failed
import app.pickleclone.ui.resources.mcp_needs_reconnect
import app.pickleclone.ui.resources.mcp_reconnect
import app.pickleclone.ui.resources.mcp_title
import app.pickleclone.ui.resources.mcp_token
import app.pickleclone.ui.resources.mcp_user_ask
import app.pickleclone.ui.resources.mcp_user_tool_list
import app.pickleclone.ui.resources.mcp_user_tool_list_close
import app.pickleclone.ui.resources.mcp_user_tool_read
import app.pickleclone.ui.resources.mcp_user_reads
import app.pickleclone.ui.resources.mcp_user_skipped
import app.pickleclone.ui.resources.peer_share_hint_apps
import app.pickleclone.vault.Vault
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/**
 * 「연결된 앱」의 MCP 서버 줄(명세 18 §9, 명세 19 §4). [query] 에 맞는 서버가 없으면 아무것도 그리지 않는다. [onServers] 는 거르지 않은 목록, [onChanged] 는 줄에서 연결을 바꾼 뒤다.
 * [known] 은 부르는 쪽이 이미 받아 둔 목록이다: 안쪽 화면에서 돌아올 때 다시 받는 동안에도 줄이 있어 보던 자리가 밀리지 않는다.
 */
@Composable
fun McpSection(vault: Vault, query: String = "", onChanged: () -> Unit = {}, known: List<McpServer> = emptyList(), onServers: (List<McpServer>) -> Unit = {}) {
    val server = LocalProactive.current.server ?: return
    val revision by server.connect.mcpRevision.collectAsState()
    val returnFailed by server.connect.mcpFailed.collectAsState()
    var attempt by remember { mutableIntStateOf(0) }
    var servers by remember { mutableStateOf(known) }
    LaunchedEffect(revision, attempt) {
        val r = server.sessions.authorized { server.api.mcpServers(it) }
        if (r is ApiResult.Ok) servers = r.value.servers
    }
    // 기기 코드 로그인은 서버가 끝내고 알린다.
    LaunchedEffect(server) { server.events.collect { if (it.type == "mcp.changed") attempt++ } }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { attempt++ }
    LaunchedEffect(servers) { onServers(servers) }
    val shown = servers.filter { it.name.contains(query.trim(), ignoreCase = true) }
    if (shown.isEmpty()) return

    Column(Modifier.fillMaxWidth()) {
        SectionTitle(stringResource(Res.string.mcp_title))
        for (target in shown) key(target.id) {
            McpServerRow(vault, target) {
                attempt++
                onChanged()
            }
        }
        if (returnFailed) Column(Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)) { ErrorBox(stringResource(Res.string.mcp_failed)) }
    }
}

/**
 * 서버 하나의 「연결」(명세 23 §2): [start] 는 로그인 창을 열고, 키를 받는 서버는 키 칸([McpTokenField])을 편다.
 * 「다른 서비스」 줄과 소개 화면(명세 25 §5)이 같이 쓴다. [run] 은 한 번에 하나만 돌린다.
 */
internal class McpConnector(
    val attempt: McpAttempt,
    val run: (suspend () -> Unit) -> Unit,
    val start: () -> Unit,
    val connectToken: () -> Unit,
) {
    var typing by mutableStateOf(false)
    var token by mutableStateOf("")
}

@Composable
internal fun rememberMcpConnector(vault: Vault, target: McpServer, onChanged: () -> Unit): McpConnector? {
    val server = LocalProactive.current.server ?: return null
    val openLink by rememberUpdatedState(rememberOpenLink())
    val current by rememberUpdatedState(target)
    val changed by rememberUpdatedState(onChanged)
    val scope = rememberCoroutineScope()
    return remember(server, vault, target.id) {
        val attempt = McpAttempt(vault)
        lateinit var connector: McpConnector
        fun run(action: suspend () -> Unit) {
            if (attempt.busy) return
            attempt.busy = true
            attempt.error = null
            scope.launch {
                action()
                attempt.busy = false
            }
        }

        suspend fun connectOAuth() {
            if (!attempt.ready()) return
            when (val r = server.connect.startMcp(current.id)) {
                is ConnectStart.Open -> openLink(r.url)
                is ConnectStart.Failed -> attempt.refused(r.code)
            }
        }

        suspend fun connectToken() {
            if (!attempt.ready()) return
            when (val r = server.sessions.authorized { server.api.connectMcp(it, current.id, token = connector.token.trim()) }) {
                is ApiResult.Ok -> {
                    connector.token = ""
                    connector.typing = false
                    changed()
                }
                is ApiResult.Failure -> attempt.refused(r.error?.code)
                is ApiResult.NetworkError -> attempt.refused(null)
            }
        }

        connector = McpConnector(
            attempt,
            run = ::run,
            start = {
                if (current.auth == "token") {
                    connector.token = ""
                    attempt.error = null
                    connector.typing = true
                } else {
                    run { connectOAuth() }
                }
            },
            connectToken = { run { connectToken() } },
        )
        connector
    }
}

/** 키를 받는 서버의 키 칸. [McpConnector.start] 를 누른 뒤에만 보인다. */
@Composable
internal fun McpTokenField(connector: McpConnector, modifier: Modifier) {
    if (!connector.typing) return
    Column(modifier, Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        SecureField(connector.token, { connector.token = it }, stringResource(Res.string.mcp_token), secret = true, enabled = !connector.attempt.busy)
        PickleButton(stringResource(Res.string.mcp_connect), connector.connectToken, Modifier.fillMaxWidth(), enabled = !connector.attempt.busy && connector.token.isNotBlank())
    }
}

/** MCP 서버 한 줄: 연결·다시 연결·끊기, 직접 추가한 서버는 「읽기는 묻지 않기」까지. [onChanged] 면 목록을 다시 읽는다. */
@Composable
internal fun McpServerRow(vault: Vault, target: McpServer, onChanged: () -> Unit) {
    val server = LocalProactive.current.server ?: return
    val connector = rememberMcpConnector(vault, target, onChanged) ?: return
    val attempt = connector.attempt
    val run = connector.run
    var leaving by remember { mutableStateOf(false) }
    val connected = target.status != "none"
    val side = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)

    suspend fun allow(tools: List<McpAllowedTool>) {
        val r = server.sessions.authorized { server.api.setMcpAllowed(it, target.id, tools) }
        if (r !is ApiResult.Ok) attempt.error = mcpError((r as? ApiResult.Failure)?.error?.code)
        onChanged()
    }

    val state = when (target.status) {
        "connected" -> stringResource(Res.string.mcp_connected)
        "reconnect" -> stringResource(Res.string.mcp_needs_reconnect)
        else -> null
    }
    val skipped = if (target.skippedTools > 0) stringResource(Res.string.mcp_user_skipped, target.skippedTools) else null
    ListRow(
        target.name,
        detail = listOfNotNull(target.host, state, skipped).joinToString("\n").ifEmpty { null },
        below = {
            Column {
                if (target.status != "connected" && !target.user) {
                    PickleButton(
                        stringResource(if (connected) Res.string.mcp_reconnect else Res.string.mcp_connect),
                        connector.start,
                        kind = ButtonKind.Text,
                        enabled = !attempt.busy,
                    )
                }
                if (connected) PickleButton(stringResource(Res.string.mcp_disconnect), { leaving = true }, kind = ButtonKind.TextDanger, enabled = !attempt.busy)
            }
        },
    )
    if (target.user && target.status != "connected") {
        Column(side) {
            McpUserSteps(
                vault,
                target.name,
                if (connected) Res.string.mcp_reconnect else Res.string.mcp_connect,
                start = { access, challenge, typed, _, serverBrowser -> server.api.connectUserMcp(access, target.id, challenge, typed, serverBrowser) },
                onConnected = onChanged,
            )
        }
    }
    McpTokenField(connector, side)
    val share = target.peerShare
    if (target.status == "connected" && share != null) {
        PeerShareRow(share, !attempt.busy, side, Res.string.peer_share_hint_apps) { next ->
            run {
                val r = server.sessions.authorized { server.api.setMcpPeerShare(it, target.id, next) }
                if (r !is ApiResult.Ok) attempt.error = mcpError((r as? ApiResult.Failure)?.error?.code)
                onChanged()
            }
        }
    }
    val tools = target.readTools
    if (target.user && target.status == "connected" && tools.isNotEmpty()) {
        SwitchRow(
            stringResource(Res.string.mcp_user_reads),
            tools.any { it.allowed },
            { on -> run { allow(if (on) tools.map { McpAllowedTool(it.name, it.hash) } else emptyList()) } },
            enabled = !attempt.busy,
        )
    }
    if (target.user && target.status == "connected") McpServerTools(target)
    Column(side, Arrangement.spacedBy(PickleTheme.spacing.sm)) { McpProblem(attempt) }

    if (leaving) {
        PickleConfirmDialog(
            title = stringResource(Res.string.mcp_disconnect_confirm, target.name),
            confirm = stringResource(Res.string.mcp_disconnect),
            onConfirm = {
                leaving = false
                run {
                    val r = server.sessions.authorized { server.api.disconnectMcp(it, target.id) }
                    if (r is ApiResult.Ok) onChanged() else attempt.error = Res.string.mcp_disconnect_failed
                }
            },
            onDismiss = { leaving = false },
            dismiss = stringResource(Res.string.cancel),
            danger = true,
        )
    }
}

/** 내 서버의 도구 목록. 접어 두고 누르면 편다. 「읽기」는 서버가 스스로 말한 것이다. */
@Composable
private fun McpServerTools(target: McpServer) {
    val lines = target.readTools.map { McpToolLine(it.title, it.description, Res.string.mcp_user_tool_read) } +
        target.askTools.map { McpToolLine(it.title, it.description, Res.string.mcp_user_ask) }
    if (lines.isEmpty()) return
    var open by rememberSaveable(target.id) { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)) {
        PickleButton(
            if (open) stringResource(Res.string.mcp_user_tool_list_close) else stringResource(Res.string.mcp_user_tool_list, lines.size),
            { open = !open },
            kind = ButtonKind.Text,
        )
        if (open) McpToolList(lines)
    }
}

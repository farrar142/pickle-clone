package app.pickleclone.ui.proactive

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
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
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ConnectStart
import app.pickleclone.protocol.McpServer
import app.pickleclone.protocol.connectMcp
import app.pickleclone.protocol.disconnectMcp
import app.pickleclone.protocol.mcpServers
import app.pickleclone.ui.SecureField
import app.pickleclone.ui.rememberOpenLink
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.connect_access_off
import app.pickleclone.ui.resources.connect_access_on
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
import app.pickleclone.ui.resources.mcp_token_rejected
import app.pickleclone.vault.KeyState
import app.pickleclone.vault.Vault
import app.pickleclone.vault.VaultError
import app.pickleclone.vault.VaultResult
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource

/** 「연결된 앱」의 MCP 서버 줄(명세 18 §9). 서버 목록이 비었으면 아무것도 그리지 않는다. */
@Composable
fun McpSection(vault: Vault, onConnected: (Boolean) -> Unit = {}) {
    val server = LocalProactive.current.server ?: return
    val revision by server.connect.mcpRevision.collectAsState()
    val returnFailed by server.connect.mcpFailed.collectAsState()
    var attempt by remember { mutableIntStateOf(0) }
    var servers by remember { mutableStateOf<List<McpServer>>(emptyList()) }
    LaunchedEffect(revision, attempt) {
        val r = server.sessions.authorized { server.api.mcpServers(it) }
        if (r is ApiResult.Ok) servers = r.value.servers
    }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { attempt++ }
    LaunchedEffect(servers) { onConnected(servers.any { it.status != "none" }) }
    if (servers.isEmpty()) return

    val openLink = rememberOpenLink()
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<StringResource?>(null) }
    var accessOff by remember { mutableStateOf(false) }
    var typing by remember { mutableStateOf<String?>(null) }
    var token by remember { mutableStateOf("") }
    var leaving by remember { mutableStateOf<McpServer?>(null) }

    fun run(action: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            action()
            busy = false
        }
    }

    fun refused(code: String?) {
        when (code) {
            "access_off" -> accessOff = true
            "key_required" -> vault.openSetup(forConnect = true)
            "mcp_token_rejected" -> error = Res.string.mcp_token_rejected
            else -> error = Res.string.mcp_failed
        }
    }

    /** 암호화 키를 확인하고 접근을 갱신한다(명세 06 의 연결과 같다). */
    suspend fun ready(): Boolean {
        val status = vault.status()
        if (status is VaultResult.Ok && status.value.key != KeyState.Ready) {
            vault.openSetup(forConnect = true)
            return false
        }
        val failure = (status as? VaultResult.Failed)?.error ?: vault.keepAccess() ?: return true
        if (failure == VaultError.NoKey) vault.openSetup(forConnect = true) else error = Res.string.mcp_failed
        return false
    }

    suspend fun connectOAuth(target: McpServer) {
        if (!ready()) return
        when (val r = server.connect.startMcp(target.id)) {
            is ConnectStart.Open -> openLink(r.url)
            is ConnectStart.Failed -> refused(r.code)
        }
    }

    suspend fun connectToken(target: McpServer) {
        if (!ready()) return
        when (val r = server.sessions.authorized { server.api.connectMcp(it, target.id, token = token.trim()) }) {
            is ApiResult.Ok -> {
                token = ""
                typing = null
                attempt++
            }
            is ApiResult.Failure -> refused(r.error?.code)
            is ApiResult.NetworkError -> refused(null)
        }
    }

    Column(Modifier.fillMaxWidth()) {
        SectionTitle(stringResource(Res.string.mcp_title))
        for (target in servers) {
            val connected = target.status != "none"
            ListRow(
                target.name,
                detail = when (target.status) {
                    "connected" -> stringResource(Res.string.mcp_connected)
                    "reconnect" -> stringResource(Res.string.mcp_needs_reconnect)
                    else -> null
                },
                below = {
                    Column {
                        if (target.status != "connected") {
                            PickleButton(
                                stringResource(if (connected) Res.string.mcp_reconnect else Res.string.mcp_connect),
                                {
                                    if (target.auth == "token") {
                                        token = ""
                                        error = null
                                        typing = target.id
                                    } else {
                                        run { connectOAuth(target) }
                                    }
                                },
                                kind = ButtonKind.Text,
                                enabled = !busy,
                            )
                        }
                        if (connected) PickleButton(stringResource(Res.string.mcp_disconnect), { leaving = target }, kind = ButtonKind.TextDanger, enabled = !busy)
                    }
                },
            )
            if (typing == target.id) {
                Column(Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal), Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                    SecureField(token, { token = it }, stringResource(Res.string.mcp_token), secret = true, enabled = !busy)
                    PickleButton(stringResource(Res.string.mcp_connect), { run { connectToken(target) } }, Modifier.fillMaxWidth(), enabled = !busy && token.isNotBlank())
                }
            }
        }
        Column(Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal), Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            (error ?: Res.string.mcp_failed.takeIf { returnFailed })?.let { ErrorBox(stringResource(it)) }
            if (accessOff) {
                ErrorBox(stringResource(Res.string.connect_access_off))
                PickleButton(
                    stringResource(Res.string.connect_access_on),
                    { run { if (vault.turnOn() == null) accessOff = false else error = Res.string.mcp_failed } },
                    Modifier.fillMaxWidth(),
                    ButtonKind.Outline,
                    !busy,
                )
            }
        }
    }

    leaving?.let { target ->
        PickleConfirmDialog(
            title = stringResource(Res.string.mcp_disconnect_confirm, target.name),
            confirm = stringResource(Res.string.mcp_disconnect),
            onConfirm = {
                leaving = null
                run {
                    val r = server.sessions.authorized { server.api.disconnectMcp(it, target.id) }
                    if (r is ApiResult.Ok) attempt++ else error = Res.string.mcp_disconnect_failed
                }
            },
            onDismiss = { leaving = null },
            dismiss = stringResource(Res.string.cancel),
            danger = true,
        )
    }
}

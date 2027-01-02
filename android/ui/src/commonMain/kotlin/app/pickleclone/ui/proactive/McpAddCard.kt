package app.pickleclone.ui.proactive

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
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
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.interpreter.Value
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.McpAllowedTool
import app.pickleclone.protocol.McpServer
import app.pickleclone.protocol.addUserMcp
import app.pickleclone.protocol.answerAction
import app.pickleclone.protocol.mcpServers
import app.pickleclone.protocol.setMcpAllowed
import app.pickleclone.ui.BundleCardFrame
import app.pickleclone.ui.cardStatus
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.connect_dismiss_failed
import app.pickleclone.ui.resources.mcp_connect
import app.pickleclone.ui.resources.mcp_reconnect
import app.pickleclone.ui.resources.mcp_user_skipped
import app.pickleclone.vault.Vault
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource

/** `mcp-add-card@1` 의 상태. [secretId]·[source]·[taskId] 는 있을 때만 온다. */
internal data class McpAddFields(
    val actionId: String,
    val version: Int,
    val name: String,
    val host: String?,
    val url: String,
    val statusText: String?,
    val connected: Boolean,
    val serverId: String?,
    val secretId: String?,
    val source: String?,
    val taskId: String?,
) {
    companion object {
        fun of(state: Value): McpAddFields {
            val fields = (state as? Value.Obj)?.fields.orEmpty()
            fun text(name: String) = (fields[name] as? Value.Str)?.v
            return McpAddFields(
                actionId = text("actionId").orEmpty(),
                version = (fields["version"] as? Value.Num)?.v?.toInt() ?: 0,
                name = text("name").orEmpty(),
                host = text("host"),
                url = text("url").orEmpty(),
                statusText = text("statusText"),
                connected = (fields["connected"] as? Value.Bool)?.v == true,
                serverId = text("serverId"),
                secretId = text("secretId"),
                source = text("source"),
                taskId = text("taskId"),
            )
        }
    }
}

/** `mcp-add-card@1`: 이름·호스트·주소를 보이고, 누른 뒤에 연결하고, 연결되면 읽기 도구의 허락을 받는다. */
@Composable
internal fun McpAddCard(card: ProactiveCard, vault: Vault) {
    val server = LocalProactive.current.server ?: return
    val fields = McpAddFields.of(card.state)
    val actionId = fields.actionId
    val version = fields.version
    val name = fields.name
    val scope = rememberCoroutineScope()
    var dismissing by remember { mutableStateOf(false) }
    var failed by remember(card.state) { mutableStateOf(false) }
    val status = card.state.cardStatus()

    BundleCardFrame(status) {
        Column(Modifier.fillMaxWidth().padding(PickleTheme.spacing.cardPadding), Arrangement.spacedBy(PickleTheme.spacing.cardGap)) {
            Text(name, style = MaterialTheme.typography.titleMedium)
            fields.host?.takeIf { it != name }?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
            Text(fields.url, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            fields.statusText?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            if (status == "open") {
                // 실패해 카드가 다시 열리면 처음 단추부터다.
                key(version) {
                    McpUserSteps(
                        vault,
                        name,
                        if (fields.connected) Res.string.mcp_reconnect else Res.string.mcp_connect,
                        start = { access, challenge, token -> server.api.addUserMcp(access, actionId, challenge, token) },
                        onConnected = {},
                        armed = card.armed,
                    ) { enabled ->
                        PickleButton(
                            stringResource(Res.string.cancel),
                            {
                                if (dismissing || !card.armed()) return@PickleButton
                                dismissing = true
                                failed = false
                                scope.launch {
                                    failed = server.sessions.authorized { server.api.answerAction(it, actionId, approve = false, version) } !is ApiResult.Ok
                                    dismissing = false
                                }
                            },
                            Modifier.fillMaxWidth(),
                            ButtonKind.Text,
                            enabled && !dismissing,
                        )
                    }
                }
            }
            if (failed) ErrorBox(stringResource(Res.string.connect_dismiss_failed))
            fields.serverId?.takeIf { status == "done" }?.let { ConnectedTools(it) }
        }
    }
}

/** 방금 연결한 서버의 읽기 도구를 아직 하나도 허락하지 않았으면 묻는다. */
@Composable
private fun ConnectedTools(serverId: String) {
    val server = LocalProactive.current.server ?: return
    val scope = rememberCoroutineScope()
    var attempt by remember { mutableIntStateOf(0) }
    var target by remember { mutableStateOf<McpServer?>(null) }
    var asking by rememberSaveable(serverId) { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<StringResource?>(null) }
    LaunchedEffect(attempt) {
        val r = server.sessions.authorized { server.api.mcpServers(it) }
        if (r is ApiResult.Ok) target = r.value.servers.firstOrNull { it.id == serverId }
    }
    val current = target ?: return
    if (current.skippedTools > 0) Text(stringResource(Res.string.mcp_user_skipped, current.skippedTools), style = MaterialTheme.typography.bodySmall)
    if (!asking || current.status != "connected" || current.readTools.isEmpty() || current.readTools.any { it.allowed }) return
    McpAllow(
        current.readTools,
        busy,
        onAllow = {
            busy = true
            error = null
            scope.launch {
                val r = server.sessions.authorized { access -> server.api.setMcpAllowed(access, serverId, current.readTools.map { McpAllowedTool(it.name, it.hash) }) }
                if (r !is ApiResult.Ok) error = mcpError((r as? ApiResult.Failure)?.error?.code)
                busy = false
                attempt++
            }
        },
        onAsk = { asking = false },
    )
    error?.let { ErrorBox(stringResource(it)) }
}

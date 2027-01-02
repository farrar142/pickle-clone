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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.interpreter.Value
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.addUserMcp
import app.pickleclone.protocol.answerAction
import app.pickleclone.protocol.mcpServers
import app.pickleclone.ui.BundleCardFrame
import app.pickleclone.ui.cardStatus
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.connect_dismiss_failed
import app.pickleclone.ui.resources.mcp_connect
import app.pickleclone.ui.resources.mcp_phone_login
import app.pickleclone.ui.resources.mcp_reconnect
import app.pickleclone.ui.resources.mcp_user_found
import app.pickleclone.ui.resources.mcp_user_skipped
import app.pickleclone.ui.resources.mcp_user_source
import app.pickleclone.ui.resources.mcp_user_source_registry
import app.pickleclone.vault.Vault
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/** `mcp-add-card@1` 의 상태. [secretId]·[source]·[taskId] 는 있을 때만 온다. [key] 면 키 칸을 열고 보인다. */
internal data class McpAddFields(
    val actionId: String,
    val version: Int,
    val name: String,
    val host: String?,
    val url: String,
    val statusText: String?,
    val connected: Boolean,
    val key: Boolean,
    val serverId: String?,
    val secretId: String?,
    val source: String?,
    val taskId: String?,
    val phone: Boolean,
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
                key = (fields["key"] as? Value.Bool)?.v == true,
                serverId = text("serverId"),
                secretId = text("secretId"),
                source = text("source"),
                taskId = text("taskId"),
                phone = (fields["phone"] as? Value.Bool)?.v == true,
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
            if (fields.source != null) Text(stringResource(Res.string.mcp_user_found), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(name, style = MaterialTheme.typography.titleMedium)
            fields.host?.takeIf { it != name }?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
            Text(fields.url, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            fields.source?.let { source ->
                val from = if (source == "registry") stringResource(Res.string.mcp_user_source_registry) else source
                Text(stringResource(Res.string.mcp_user_source, from), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            fields.statusText?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            if (status == "open") {
                // 실패해 카드가 다시 열리면 처음 단추부터다.
                key(version) {
                    McpUserSteps(
                        vault,
                        name,
                        when {
                            fields.phone -> Res.string.mcp_phone_login
                            fields.connected -> Res.string.mcp_reconnect
                            else -> Res.string.mcp_connect
                        },
                        start = { access, challenge, token, secretId, serverBrowser -> server.api.addUserMcp(access, actionId, challenge, token, secretId, serverBrowser) },
                        onConnected = {},
                        armed = card.armed,
                        keyFirst = fields.key,
                        saved = McpSaved(fields.url, fields.secretId),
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
            fields.serverId?.takeIf { status == "done" }?.let { SkippedTools(it) }
        }
    }
}

/** 방금 연결한 서버에서 쓸 수 없어 뺀 도구가 있으면 알린다. */
@Composable
private fun SkippedTools(serverId: String) {
    val server = LocalProactive.current.server ?: return
    var skipped by remember { mutableIntStateOf(0) }
    LaunchedEffect(serverId) {
        val r = server.sessions.authorized { server.api.mcpServers(it) }
        if (r is ApiResult.Ok) skipped = r.value.servers.firstOrNull { it.id == serverId }?.skippedTools ?: 0
    }
    if (skipped > 0) Text(stringResource(Res.string.mcp_user_skipped, skipped), style = MaterialTheme.typography.bodySmall)
}

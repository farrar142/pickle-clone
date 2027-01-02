package app.pickleclone.ui.proactive

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.McpUserConnect
import app.pickleclone.protocol.features
import app.pickleclone.ui.SecureField
import app.pickleclone.ui.rememberOpenLink
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.connect_access_off
import app.pickleclone.ui.resources.connect_access_on
import app.pickleclone.ui.resources.mcp_connect
import app.pickleclone.ui.resources.mcp_failed
import app.pickleclone.ui.resources.mcp_saved_connect
import app.pickleclone.ui.resources.mcp_saved_none
import app.pickleclone.ui.resources.mcp_secret_site
import app.pickleclone.ui.resources.mcp_token
import app.pickleclone.ui.resources.mcp_token_rejected
import app.pickleclone.ui.resources.mcp_user_address_blocked
import app.pickleclone.ui.resources.mcp_user_auth_host
import app.pickleclone.ui.resources.mcp_user_auth_unsupported
import app.pickleclone.ui.resources.mcp_user_code
import app.pickleclone.ui.resources.mcp_user_not_mcp
import app.pickleclone.ui.resources.mcp_user_in_chat
import app.pickleclone.ui.resources.mcp_user_open_login
import app.pickleclone.ui.resources.mcp_user_tools_changed
import app.pickleclone.ui.resources.mcp_user_unreachable
import app.pickleclone.vault.KeyState
import app.pickleclone.vault.Vault
import app.pickleclone.vault.VaultError
import app.pickleclone.vault.VaultItemView
import app.pickleclone.vault.VaultResult
import io.ktor.http.Url
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource

/** 채팅을 열고 말을 보내는 길(「연결 추가」에서 찾지 못한 서비스). 채팅이 없는 곳에서는 null. */
val LocalSayInChat = compositionLocalOf<((String) -> Unit)?> { null }

internal fun mcpError(code: String?): StringResource = when (code) {
    "mcp_address_blocked" -> Res.string.mcp_user_address_blocked
    "mcp_unreachable" -> Res.string.mcp_user_unreachable
    "mcp_not_mcp" -> Res.string.mcp_user_not_mcp
    "mcp_auth_unsupported" -> Res.string.mcp_user_auth_unsupported
    "mcp_token_rejected" -> Res.string.mcp_token_rejected
    "mcp_tools_changed" -> Res.string.mcp_user_tools_changed
    "mcp_secret_site" -> Res.string.mcp_secret_site
    else -> Res.string.mcp_failed
}

/** MCP 연결을 시작하는 누름의 상태: 키 확인·접근 갱신·거절의 까닭. */
internal class McpAttempt(private val vault: Vault) {
    var busy by mutableStateOf(false)
    var error by mutableStateOf<StringResource?>(null)
    var accessOff by mutableStateOf(false)

    fun refused(code: String?) {
        when (code) {
            "access_off" -> accessOff = true
            "key_required" -> vault.openSetup(forConnect = true)
            else -> error = mcpError(code)
        }
    }

    /** 암호화 키를 확인하고 접근을 갱신한다(명세 06 의 연결과 같다). */
    suspend fun ready(mayAsk: Boolean = true): Boolean {
        val status = vault.status()
        val failure = if (status is VaultResult.Ok && status.value.key != KeyState.Ready) {
            VaultError.NoKey
        } else {
            (status as? VaultResult.Failed)?.error ?: vault.keepAccess() ?: return true
        }
        if (failure != VaultError.NoKey) {
            error = Res.string.mcp_failed
            return false
        }
        if (!mayAsk) return false
        // 키를 만들고 돌아오면 누르던 연결을 이어 간다. 만들지 않고 닫았으면 그만둔다.
        vault.openSetup(forConnect = true)
        vault.setupOpen.first { !it }
        return ready(mayAsk = false)
    }

    suspend fun turnOn() {
        if (vault.turnOn() == null) accessOff = false else error = Res.string.mcp_failed
    }
}

/** 거절의 까닭과 「접근 켜기」. */
@Composable
internal fun McpProblem(attempt: McpAttempt, fallback: StringResource? = null) {
    val scope = rememberCoroutineScope()
    (attempt.error ?: fallback)?.let { ErrorBox(stringResource(it)) }
    if (attempt.accessOff) {
        ErrorBox(stringResource(Res.string.connect_access_off))
        PickleButton(stringResource(Res.string.connect_access_on), { scope.launch { attempt.turnOn() } }, Modifier.fillMaxWidth(), ButtonKind.Outline)
    }
}

/** 저장한 비밀 정보로 연결할 수 있는 자리. [url] 은 서버 주소, [picked] 는 말로 고른 것이다. */
internal class McpSaved(val url: String, val picked: String?)

/** 「특정 사이트에서만 사용」을 껐거나 적어 둔 사이트가 서버의 호스트이거나 그 상위면 쓸 수 있다(서버도 같게 본다). */
private fun secretFits(sites: List<String>?, url: String): Boolean {
    if (sites.isNullOrEmpty()) return true
    val host = runCatching { Url(url).host }.getOrNull() ?: return false
    return sites.any { host == it || host.endsWith(".$it") }
}

/** [url] 에 쓸 수 있는 저장한 비밀 정보. 읽기 전에는 null. */
@Composable
private fun secretsFor(vault: Vault, url: String): List<VaultItemView>? {
    val revision by vault.revision.collectAsState()
    var items by remember { mutableStateOf<List<VaultItemView>?>(null) }
    LaunchedEffect(revision, url) {
        val overview = (vault.status() as? VaultResult.Ok)?.value?.overview ?: return@LaunchedEffect
        items = overview.items.filter { it.kind == "secret" && it.keyId == overview.key?.keyId && secretFits(it.sites, url) }
    }
    return items
}

@Composable
private fun SecretRow(label: String, selected: Boolean, enabled: Boolean, onSelect: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.row).selectable(selected, enabled, Role.RadioButton, onClick = onSelect),
        Arrangement.spacedBy(PickleTheme.spacing.md),
        Alignment.CenterVertically,
    ) {
        RadioButton(selected, onClick = null, enabled = enabled)
        Text(label, style = MaterialTheme.typography.bodyLarge)
    }
}

/**
 * 직접 추가한 서버의 연결 절차. [start] 의 답(연결됨·토큰·로그인·기기 코드·확인 중·연결 작업)을 따라간다.
 * [name] 의 로그인하는 곳이 서버와 다르면 알리고 한 번 더 누르게 한다.
 * [keyFirst] 면 누르기 전에 키 칸을 연다. [saved] 가 있으면 키 칸에서 저장한 비밀 정보도 고른다.
 */
@Composable
internal fun McpUserSteps(
    vault: Vault,
    name: String,
    label: StringResource,
    start: suspend (accessToken: String, appChallenge: String, token: String?, secretId: String?, serverBrowser: Boolean) -> ApiResult<McpUserConnect>,
    onConnected: () -> Unit,
    armed: () -> Boolean = { true },
    keyFirst: Boolean = false,
    saved: McpSaved? = null,
    other: @Composable ColumnScope.(enabled: Boolean) -> Unit = {},
) {
    val server = LocalProactive.current.server ?: return
    val attempt = remember { McpAttempt(vault) }
    val openLink = rememberOpenLink()
    val scope = rememberCoroutineScope()
    var step by remember { mutableStateOf<McpUserConnect?>(null) }
    var token by remember { mutableStateOf("") }
    var picked by remember { mutableStateOf(saved?.picked) }

    fun press(typed: String?, secretId: String? = null) {
        if (attempt.busy || !armed()) return
        attempt.busy = true
        attempt.error = null
        scope.launch {
            if (attempt.ready()) {
                val serverBrowser = (server.sessions.authorized { server.api.features(it) } as? ApiResult.Ok)?.value?.mcpServerBrowser == true
                when (val r = server.connect.startUserMcp { access, challenge -> start(access, challenge, typed, secretId, serverBrowser) }) {
                    is ApiResult.Ok -> {
                        val next = r.value
                        // 확인 중의 결과는 카드에 온다. 칸을 그대로 두어야 실패한 뒤 다시 누를 수 있다.
                        if (next.kind != "pending") step = next
                        if (next.kind == "connected") {
                            token = ""
                            onConnected()
                        }
                        if (next.kind == "oauth" && next.authHost == null) next.url?.let(openLink)
                    }
                    is ApiResult.Failure -> attempt.refused(r.error?.code)
                    is ApiResult.NetworkError -> attempt.refused(null)
                }
            }
            attempt.busy = false
        }
    }

    Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        val current = step
        current?.authHost?.let { Text(stringResource(Res.string.mcp_user_auth_host, name, it), style = MaterialTheme.typography.bodyMedium) }
        when (current?.kind ?: "token".takeIf { keyFirst }) {
            "token" -> {
                SecureField(
                    token,
                    {
                        token = it
                        picked = null
                    },
                    stringResource(Res.string.mcp_token), secret = true, enabled = !attempt.busy,
                )
                var secret: String? = null
                if (saved != null) {
                    val secrets = secretsFor(vault, saved.url)
                    secret = picked?.takeIf { id -> secrets?.any { it.id == id } == true }
                    if (secrets?.isEmpty() == true) {
                        Text(stringResource(Res.string.mcp_saved_none), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    } else if (secrets != null) {
                        Text(stringResource(Res.string.mcp_saved_connect), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Column(Modifier.selectableGroup()) {
                            for (item in secrets) {
                                SecretRow(item.label.orEmpty(), item.id == secret, !attempt.busy) {
                                    picked = item.id
                                    token = ""
                                }
                            }
                        }
                    }
                }
                PickleButton(
                    stringResource(Res.string.mcp_connect),
                    { if (secret != null) press(null, secret) else press(token.trim()) },
                    Modifier.fillMaxWidth(),
                    enabled = !attempt.busy && (secret != null || token.isNotBlank()),
                )
            }
            "oauth" -> current?.url?.let { url -> PickleButton(stringResource(Res.string.mcp_user_open_login), { openLink(url) }, Modifier.fillMaxWidth()) }
            "device" -> {
                Text(stringResource(Res.string.mcp_user_code), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(current?.userCode.orEmpty(), style = MaterialTheme.typography.headlineSmall)
                current?.verificationUri?.let { uri -> PickleButton(stringResource(Res.string.mcp_user_open_login), { openLink(uri) }, Modifier.fillMaxWidth()) }
            }
            "connected" -> Unit
            "task" -> Text(stringResource(Res.string.mcp_user_in_chat), style = MaterialTheme.typography.bodyMedium)
            else -> PickleButton(stringResource(label), { press(null) }, Modifier.fillMaxWidth(), enabled = !attempt.busy)
        }
        other(!attempt.busy)
        McpProblem(attempt)
    }
}

/** 도구 한 줄. [kind] 가 있으면 읽기인지 매번 묻는지 보인다. */
internal class McpToolLine(val title: String, val description: String, val kind: StringResource? = null)

/** 「연결된 앱」의 도구 목록. */
@Composable
internal fun McpToolList(lines: List<McpToolLine>) {
    Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        for (line in lines) {
            Column {
                Text(line.title, style = MaterialTheme.typography.bodyMedium)
                line.kind?.let { Text(stringResource(it), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                if (line.description.isNotEmpty()) Text(line.description, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

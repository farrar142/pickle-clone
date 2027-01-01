package app.pickleclone.ui.proactive

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.cancelTask
import app.pickleclone.protocol.startNaverSetup
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.connect_access_off
import app.pickleclone.ui.resources.connect_access_on
import app.pickleclone.ui.resources.connect_failed
import app.pickleclone.ui.resources.connect_failed_network
import app.pickleclone.ui.resources.connect_failed_too_many
import app.pickleclone.ui.resources.connect_naver_no_chat
import app.pickleclone.ui.resources.connect_naver_setup
import app.pickleclone.ui.resources.connect_naver_setup_cancel
import app.pickleclone.vault.KeyState
import app.pickleclone.vault.Vault
import app.pickleclone.vault.NaverSetupKey
import app.pickleclone.vault.VaultError
import app.pickleclone.vault.VaultResult
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource

/** 네이버 연결 카드의 「설정 맡기기」와 「설정 요청 취소」(명세 21 §10). [running] 은 서버에 진행 중인 설정 작업. */
@Composable
internal fun NaverSetupButtons(server: ProactiveServer, vault: Vault, actionId: String?, running: String?, armed: () -> Boolean) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var taskId by remember(running) { mutableStateOf(running) }
    var accessOff by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<StringResource?>(null) }

    fun failed(e: VaultError) {
        if (e == VaultError.NoKey) vault.openSetup(forConnect = true) else error = if (e == VaultError.Network) Res.string.connect_failed_network else Res.string.connect_failed
    }

    fun run(action: suspend () -> Unit) {
        if (busy || !armed()) return
        busy = true
        error = null
        scope.launch {
            action()
            busy = false
        }
    }

    suspend fun start() {
        when (val status = vault.status()) {
            is VaultResult.Failed -> return failed(status.error)
            is VaultResult.Ok -> if (status.value.key != KeyState.Ready) return vault.openSetup(forConnect = true)
        }
        vault.keepAccess()?.let { return failed(it) }
        val key = NaverSetupKey()
        when (val result = server.sessions.authorized { server.api.startNaverSetup(it, key.publicKey, actionId) }) {
            is ApiResult.Ok -> {
                taskId = result.value.taskId
                // 앞서 부탁한 것이 돌고 있으면 그때의 키를 그대로 둔다.
                if (result.value.publicKey == key.publicKey) server.connect.keepSetup(result.value.taskId, key.encode(), actionId)
            }
            is ApiResult.Failure -> when (result.error?.code) {
                "access_off" -> accessOff = true
                "key_required" -> vault.openSetup(forConnect = true)
                "rate_limited" -> error = Res.string.connect_failed_too_many
                else -> error = Res.string.connect_failed
            }
            is ApiResult.NetworkError -> error = Res.string.connect_failed_network
        }
    }

    suspend fun cancel(id: String) {
        when (val result = server.sessions.authorized { server.api.cancelTask(it, id) }) {
            is ApiResult.Ok -> {
                taskId = null
                server.connect.dropSetup()
            }
            // 이미 끝난 작업.
            is ApiResult.Failure -> if (result.error?.code == "task_ending") taskId = null else error = Res.string.connect_failed
            is ApiResult.NetworkError -> error = Res.string.connect_failed_network
        }
    }

    val current = taskId
    if (current != null) {
        PickleButton(stringResource(Res.string.connect_naver_setup_cancel), { run { cancel(current) } }, Modifier.fillMaxWidth(), ButtonKind.Text, !busy)
    } else {
        PickleButton(stringResource(Res.string.connect_naver_setup), { run { start() } }, Modifier.fillMaxWidth(), enabled = !busy)
    }
    Text(stringResource(Res.string.connect_naver_no_chat), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    if (accessOff) {
        Text(stringResource(Res.string.connect_access_off), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        PickleButton(stringResource(Res.string.connect_access_on), { run { vault.turnOn()?.let(::failed) ?: run { accessOff = false } } }, Modifier.fillMaxWidth(), ButtonKind.Outline, !busy)
    }
    error?.let { Text(stringResource(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
}

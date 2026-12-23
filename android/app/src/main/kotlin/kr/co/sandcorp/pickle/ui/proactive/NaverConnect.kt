package kr.co.sandcorp.pickle.ui.proactive

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.ConnectRequest
import kr.co.sandcorp.pickle.ui.SecureField
import kr.co.sandcorp.pickle.ui.SecureScreen
import kr.co.sandcorp.pickle.vault.KeyState
import kr.co.sandcorp.pickle.vault.Vault
import kr.co.sandcorp.pickle.vault.VaultError
import kr.co.sandcorp.pickle.vault.VaultRecord
import kr.co.sandcorp.pickle.vault.VaultResult

/** 서버의 네이버 연결(#471)이 병합되고 `POST /v1/connections/naver` 의 모양을 맞춰 본 뒤 켠다. */
internal const val NAVER_CONNECT_READY = false

private const val NAVER_SITE = "naver.com"

/** 아이디만 적어도 된다. 네이버 메일 주소가 아니면 null. */
internal fun naverAddress(input: String): String? {
    val text = input.trim().lowercase()
    val full = if ('@' in text) text else "$text@$NAVER_SITE"
    return full.takeIf { it.matches(Regex("[a-z0-9._-]+@naver\\.com")) }
}

private val SECTIONS = listOf(
    R.string.connect_read_title to listOf(R.string.connect_read_inbox_naver, R.string.connect_read_sent, R.string.connect_read_asked_naver),
    R.string.connect_memory_title to listOf(R.string.connect_memory_kept, R.string.connect_memory_not_kept, R.string.connect_memory_after, R.string.connect_memory_delete),
    R.string.connect_model_title to listOf(R.string.connect_model),
    R.string.connect_does_title to listOf(R.string.connect_does_naver, R.string.connect_does_not_naver),
    R.string.connect_naver_steps_title to listOf(R.string.connect_naver_step_2fa, R.string.connect_naver_step_password, R.string.connect_naver_step_imap),
)

/**
 * 네이버의 「연결 전 안내」와 입력(명세 06 §4·§10). 비밀번호는 암호화 기록으로만 나간다.
 * 보냈으면 [onSent]. 로그인에 실패하면 [ConnectOverlay] 가 알린다.
 */
@Composable
internal fun NaverConnect(vault: Vault, request: ConnectRequest, onSent: () -> Unit) {
    val server = LocalProactive.current.server ?: return
    SecureScreen()
    val scope = rememberCoroutineScope()
    var address by remember { mutableStateOf("") }
    // 저장되는 상태(rememberSaveable)에 두지 않는다.
    var password by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var accessOff by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<Int?>(null) }

    fun failed(e: VaultError) {
        if (e == VaultError.NoKey) vault.openSetup() else error = if (e == VaultError.Network) R.string.connect_failed_network else R.string.connect_failed
    }

    suspend fun send(account: String) {
        when (val status = vault.status()) {
            is VaultResult.Failed -> return failed(status.error)
            is VaultResult.Ok -> if (status.value.key != KeyState.Ready) return vault.openSetup()
        }
        vault.keepAccess()?.let { return failed(it) }
        // 네이버가 나눠 보여 주는 대로 붙여 넣어도 된다.
        val sealed = when (val r = vault.sealConnection(password.filterNot { it.isWhitespace() }, NAVER_SITE)) {
            is VaultResult.Failed -> return failed(r.error)
            is VaultResult.Ok -> r.value
        }
        val record = Json.encodeToJsonElement(VaultRecord.serializer(), sealed.record).jsonObject
        val result = server.connect.connectNaver(request, account, record, sealed.bind)
        if (result == null) {
            password = ""
            onSent()
            return
        }
        when (result.code) {
            "access_off" -> accessOff = true
            "key_required", "key_mismatch" -> vault.openSetup()
            "invalid_email" -> error = R.string.connect_failed_naver_email
            "rate_limited" -> error = R.string.connect_failed_too_many
            null -> error = R.string.connect_failed_network
            else -> error = R.string.connect_failed
        }
    }

    fun run(action: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            action()
            busy = false
        }
    }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = PickleTheme.spacing.screenHorizontal),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
    ) {
        Text(stringResource(R.string.connect_naver_warning), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
        for ((title, lines) in SECTIONS) {
            Text(stringResource(title), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurface)
            for (line in lines) Text(stringResource(line), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        SecureField(address, { address = it }, stringResource(R.string.connect_naver_address), keyboardType = KeyboardType.Email, enabled = !busy)
        SecureField(password, { password = it }, stringResource(R.string.connect_naver_password), secret = true, enabled = !busy)
        error?.let { Text(stringResource(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
        if (accessOff) {
            Text(stringResource(R.string.connect_access_off), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            TextButton(
                onClick = { run { vault.turnOn()?.let(::failed) ?: run { accessOff = false } } },
                enabled = !busy,
                modifier = Modifier.fillMaxWidth(),
            ) { Text(stringResource(R.string.connect_access_on)) }
        }
        val account = naverAddress(address)
        Button(
            onClick = { account?.let { run { send(it) } } },
            enabled = !busy && account != null && password.isNotBlank(),
            modifier = Modifier.fillMaxWidth(),
        ) { Text(stringResource(R.string.connect_agree)) }
    }
}

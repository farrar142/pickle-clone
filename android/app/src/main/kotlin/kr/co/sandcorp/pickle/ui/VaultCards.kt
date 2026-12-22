package kr.co.sandcorp.pickle.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleIcons
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.interpreter.ResolvedNode
import kr.co.sandcorp.pickle.interpreter.Value
import kr.co.sandcorp.pickle.vault.KeyState
import kr.co.sandcorp.pickle.vault.Vault
import kr.co.sandcorp.pickle.vault.VaultError
import kr.co.sandcorp.pickle.vault.VaultResult

const val SECRET_FORM = "SecretForm"

private fun ResolvedNode.text(key: String): String? = (props[key] as? Value.Str)?.v?.takeIf { it.isNotEmpty() }

/** 이 앱 판이 그릴 줄 아는 양식. */
private val FORMS = setOf("login", "access")

/**
 * 입력 카드 `vault-card@1`(명세 §2·§10). 서버는 어느 양식인지와 사이트만 정하고,
 * 입력칸·단추는 여기 고정돼 있으며 넣은 값은 번들 해석기의 상태에 들어가지 않는다.
 */
@Composable
internal fun SecretFormCard(node: ResolvedNode, vault: Vault) {
    val form = node.text("form")
    val requestId = node.text("requestId")
    if (form !in FORMS || requestId == null) {
        CardFrame { Text(stringResource(R.string.vault_update_app), style = MaterialTheme.typography.bodyMedium) }
        return
    }
    val site = node.text("site").orEmpty()
    val status = node.text("status") ?: "open"
    var saved by remember(requestId) { mutableStateOf(false) }
    var dismissed by remember(requestId) { mutableStateOf(false) }
    var error by remember(requestId) { mutableStateOf<VaultError?>(null) }
    var busy by remember(requestId) { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val title = if (form == "access") stringResource(R.string.vault_access_off) else stringResource(R.string.vault_login_title, site)
    val open = status == "open" && !saved && !dismissed

    fun run(action: suspend () -> VaultError?, onDone: () -> Unit) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            error = action()
            busy = false
            when (error) {
                null -> onDone()
                VaultError.NoKey -> vault.openSetup()
                else -> Unit
            }
        }
    }

    CardFrame {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(title, modifier = Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
            if (open) {
                IconButton(onClick = { run({ vault.dismiss(requestId) }) { dismissed = true } }, enabled = !busy) {
                    Icon(painterResource(PickleIcons.Close), contentDescription = stringResource(R.string.close), modifier = Modifier.size(PickleTheme.sizes.iconMd))
                }
            }
        }
        when {
            saved || status == "done" -> Text(
                node.text("doneText") ?: stringResource(if (form == "access") R.string.vault_access_done else R.string.vault_saved),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            open -> KeyGate(vault) {
                if (form == "access") {
                    Button(onClick = { run({ vault.approveAccess(requestId) }) { saved = true } }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                        Text(stringResource(R.string.vault_access_on))
                    }
                } else {
                    var username by remember(requestId) { mutableStateOf("") }
                    var password by remember(requestId) { mutableStateOf("") }
                    SecureField(username, { username = it }, stringResource(R.string.vault_username), keyboardType = KeyboardType.Email, enabled = !busy)
                    SecureField(password, { password = it }, stringResource(R.string.vault_password), secret = true, enabled = !busy)
                    Button(
                        onClick = {
                            run({ vault.saveLogin(requestId, site, username, password) }) {
                                saved = true
                                username = ""
                                password = ""
                            }
                        },
                        enabled = !busy && username.isNotBlank() && password.isNotEmpty(),
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text(stringResource(R.string.vault_save)) }
                    TextButton(onClick = { run({ vault.dismiss(requestId, "forgot") }) { dismissed = true } }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                        Text(stringResource(R.string.vault_forgot))
                    }
                }
            }
        }
        error?.takeIf { it != VaultError.NoKey }?.let { VaultErrorText(it, if (form == "access") R.string.vault_access_failed else R.string.vault_save_failed) }
    }
}

@Composable
internal fun VaultErrorText(error: VaultError, fallback: Int) {
    val message = when (error) {
        VaultError.Network -> R.string.vault_error_network
        VaultError.Invalid -> R.string.vault_error_invalid
        else -> fallback
    }
    Text(stringResource(message), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
}

/** 키가 있고 서버와 같을 때만 [content] 를 그린다. 아니면 키 설정 화면으로 가는 단추. */
@Composable
private fun KeyGate(vault: Vault, content: @Composable () -> Unit) {
    val revision by vault.revision.collectAsState()
    var attempt by remember { mutableIntStateOf(0) }
    var state by remember { mutableStateOf<VaultResult<KeyState>?>(null) }
    LaunchedEffect(revision, attempt) {
        state = when (val r = vault.status()) {
            is VaultResult.Ok -> VaultResult.Ok(r.value.key)
            is VaultResult.Failed -> r
        }
    }
    when (val s = state) {
        null -> Box(Modifier.fillMaxWidth(), Alignment.Center) { CircularProgressIndicator(Modifier.size(PickleTheme.sizes.icon)) }
        is VaultResult.Failed -> Column {
            VaultErrorText(s.error, R.string.vault_load_failed)
            TextButton(onClick = { state = null; attempt++ }) { Text(stringResource(R.string.connect_retry)) }
        }
        is VaultResult.Ok -> when (s.value) {
            KeyState.Ready -> content()
            KeyState.NoServerKey -> Button(onClick = vault::openSetup, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.vault_create_key)) }
            KeyState.Mismatch -> Button(onClick = vault::openSetup, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.vault_key_mismatch)) }
        }
    }
}

@Composable
private fun CardFrame(content: @Composable () -> Unit) {
    Surface(
        Modifier.fillMaxWidth(),
        shape = PickleTheme.shapes.card,
        color = PickleTheme.colors.bubbleAgent,
        contentColor = PickleTheme.colors.onBubbleAgent,
        tonalElevation = PickleTheme.elevation.flat,
    ) {
        Column(Modifier.padding(PickleTheme.spacing.cardPadding), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) { content() }
    }
}

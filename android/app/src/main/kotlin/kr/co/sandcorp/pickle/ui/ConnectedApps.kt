package kr.co.sandcorp.pickle.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.ui.proactive.CONNECT_PAGE
import kr.co.sandcorp.pickle.ui.proactive.ConnectPage
import kr.co.sandcorp.pickle.ui.proactive.ConnectSection
import kr.co.sandcorp.pickle.ui.proactive.LocalProactive
import kr.co.sandcorp.pickle.vault.KeyState
import kr.co.sandcorp.pickle.vault.Vault
import kr.co.sandcorp.pickle.vault.VaultError
import kr.co.sandcorp.pickle.vault.VaultItemView
import kr.co.sandcorp.pickle.vault.VaultResult

/** 「연결된 앱 및 서비스」: 저장한 로그인의 목록과 바꾸기·연결 끊기. [editing] 은 연 항목의 id. */
@Composable
internal fun ConnectedApps(vault: Vault, editing: String?, onEdit: (String?) -> Unit) {
    val revision by vault.revision.collectAsState()
    var attempt by remember { mutableIntStateOf(0) }
    var items by remember { mutableStateOf<VaultResult<List<VaultItemView>>?>(null) }
    LaunchedEffect(revision, attempt) {
        items = when (val r = vault.status()) {
            is VaultResult.Ok -> VaultResult.Ok(r.value.overview.items.filter { it.kind == "login" })
            is VaultResult.Failed -> r
        }
    }
    // 다른 금고 화면과 같이, 키가 없거나 다르면 키 설정 화면이 먼저 뜬다(명세 §2).
    LaunchedEffect(Unit) {
        val status = vault.status()
        if (status is VaultResult.Ok && status.value.key != KeyState.Ready) vault.openSetup()
    }
    SecureScreen()
    val ready = LocalProactive.current.ready
    if (ready.connections && editing?.startsWith(CONNECT_PAGE) == true) return ConnectPage(vault, editing, onEdit)
    if (editing == ACCESS_LOG) return AccessLogScreen(vault)
    Box(Modifier.fillMaxSize()) {
        when (val s = items) {
            null -> CircularProgressIndicator(Modifier.align(Alignment.Center))
            is VaultResult.Failed -> Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
                VaultErrorText(s.error, R.string.vault_load_failed)
                TextButton(onClick = { items = null; attempt++ }) { Text(stringResource(R.string.connect_retry)) }
            }
            is VaultResult.Ok -> {
                val item = s.value.firstOrNull { it.id == editing }
                when {
                    item != null -> EditLogin(vault, item) { onEdit(null) }
                    else -> {
                        // 빈 상태 글도 목록 안에 둔다: 목록에 덮인 요소는 화면 읽기의 트리에서 빠진다.
                        LazyColumn(Modifier.fillMaxSize()) {
                            item { AccessLogRow(Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)) { onEdit(ACCESS_LOG) } }
                            if (ready.connections) item { ConnectSection(vault, onOpen = onEdit) }
                            if (s.value.isEmpty()) item {
                                Text(
                                    stringResource(R.string.vault_apps_empty),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal),
                                )
                            }
                            items(s.value, key = { it.id }) { row -> LoginRow(row) { onEdit(row.id) } }
                            item { Box(Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)) { KeyGate(vault) {} } }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun LoginRow(item: VaultItemView, onClick: () -> Unit) {
    Column(
        Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget).clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
    ) {
        Text(item.site.orEmpty(), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
        Text(item.username.orEmpty(), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun EditLogin(vault: Vault, item: VaultItemView, onDone: () -> Unit) {
    var username by remember(item.id) { mutableStateOf(item.username.orEmpty()) }
    var password by remember(item.id) { mutableStateOf("") }
    var totp by remember(item.id) { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<VaultError?>(null) }
    var confirming by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val site = item.site.orEmpty()

    fun run(action: suspend () -> VaultError?) {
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

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = PickleTheme.spacing.screenHorizontal),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
    ) {
        Text(site, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
        KeyGate(vault) {
            SecureField(username, { username = it }, stringResource(R.string.vault_username), keyboardType = KeyboardType.Email, enabled = !busy)
            SecureField(password, { password = it }, stringResource(R.string.vault_password), secret = true, enabled = !busy)
            SecureField(totp, { totp = it }, stringResource(if (item.hasTotp) R.string.vault_totp_saved else R.string.vault_totp), secret = true, enabled = !busy)
            error?.takeIf { it != VaultError.NoKey }?.let { VaultErrorText(it, R.string.vault_save_failed) }
            Button(
                onClick = { run { vault.updateLogin(item, username, password, totp) } },
                enabled = !busy && username.isNotBlank(),
                modifier = Modifier.fillMaxWidth(),
            ) { Text(stringResource(R.string.vault_update)) }
            TextButton(onClick = { confirming = true }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                Text(stringResource(R.string.vault_disconnect), color = MaterialTheme.colorScheme.error)
            }
        }
    }
    if (confirming) {
        AlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text(stringResource(R.string.vault_disconnect_confirm, site)) },
            text = { Text(item.username.orEmpty()) },
            confirmButton = {
                TextButton(onClick = { confirming = false; run { vault.deleteItem(item.id) } }) {
                    Text(stringResource(R.string.vault_disconnect), color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = { TextButton(onClick = { confirming = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}

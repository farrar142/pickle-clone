package kr.co.sandcorp.pickle.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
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
import kr.co.sandcorp.pickle.vault.KeyState
import kr.co.sandcorp.pickle.vault.Vault
import kr.co.sandcorp.pickle.vault.VaultError
import kr.co.sandcorp.pickle.vault.VaultItemView
import kr.co.sandcorp.pickle.vault.VaultResult
import kr.co.sandcorp.pickle.vault.siteOf

/** 새로 넣는 화면을 여는 `editing` 값. 서버의 id 와 겹치지 않는다. */
private const val NEW_ITEM = "new"
private const val MAX_SITES = 8

/** 「연결된 결제 수단」. [editing] 은 연 항목의 id 나 [NEW_ITEM]. */
@Composable
internal fun PaymentMethods(vault: Vault, editing: String?, onEdit: (String?) -> Unit) {
    VaultItemList(
        vault = vault,
        kind = "card",
        editing = editing,
        onEdit = onEdit,
        empty = R.string.vault_payments_empty,
        add = R.string.vault_card_add,
        title = { item -> stringResource(R.string.vault_card_tail, item.card?.last4.orEmpty()) },
        subtitle = { item -> item.card?.exp },
        newItem = { done -> AddCard(vault, done) },
        openItem = { item, done -> CardDetail(vault, item, done) },
    )
}

/** 「추가 비밀 정보」. */
@Composable
internal fun SecretItems(vault: Vault, editing: String?, onEdit: (String?) -> Unit) {
    VaultItemList(
        vault = vault,
        kind = "secret",
        editing = editing,
        onEdit = onEdit,
        empty = R.string.vault_secrets_empty,
        add = R.string.vault_secret_add,
        title = { item -> item.label.orEmpty() },
        subtitle = { null },
        newItem = { done -> AddSecret(vault, done) },
        openItem = { item, done -> SecretDetail(vault, item, done) },
    )
}

@Composable
private fun VaultItemList(
    vault: Vault,
    kind: String,
    editing: String?,
    onEdit: (String?) -> Unit,
    empty: Int,
    add: Int,
    title: @Composable (VaultItemView) -> String,
    subtitle: (VaultItemView) -> String?,
    newItem: @Composable (done: () -> Unit) -> Unit,
    openItem: @Composable (VaultItemView, done: () -> Unit) -> Unit,
) {
    val revision by vault.revision.collectAsState()
    var attempt by remember { mutableIntStateOf(0) }
    var items by remember { mutableStateOf<VaultResult<List<VaultItemView>>?>(null) }
    LaunchedEffect(revision, attempt) {
        items = when (val r = vault.status()) {
            is VaultResult.Ok -> VaultResult.Ok(r.value.overview.items.filter { it.kind == kind })
            is VaultResult.Failed -> r
        }
    }
    // 들어올 때 키가 없거나 다르면 키 설정 화면이 먼저 뜬다(명세 §2). 닫고 나면 단추로 남는다.
    LaunchedEffect(Unit) {
        val status = vault.status()
        if (status is VaultResult.Ok && status.value.key != KeyState.Ready) vault.openSetup()
    }
    SecureScreen()
    if (editing == ACCESS_LOG) return AccessLogScreen(vault)
    Box(Modifier.fillMaxSize()) {
        when (val s = items) {
            null -> CircularProgressIndicator(Modifier.align(Alignment.Center))
            is VaultResult.Failed -> Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
                VaultErrorText(s.error, R.string.vault_load_failed)
                TextButton(onClick = { items = null; attempt++ }) { Text(stringResource(R.string.connect_retry)) }
            }
            is VaultResult.Ok -> {
                val done = { onEdit(null) }
                val item = s.value.firstOrNull { it.id == editing }
                when {
                    editing == NEW_ITEM -> Form { KeyGate(vault) { newItem(done) } }
                    item != null -> Form { KeyGate(vault) { openItem(item, done) } }
                    else -> Form {
                        AccessLogRow { onEdit(ACCESS_LOG) }
                        if (s.value.isEmpty()) Text(stringResource(empty), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        for (row in s.value) ItemRow(title(row), subtitle(row)) { onEdit(row.id) }
                        KeyGate(vault) {
                            Button(onClick = { onEdit(NEW_ITEM) }, modifier = Modifier.fillMaxWidth()) { Text(stringResource(add)) }
                        }
                    }
                }
            }
        }
    }
}

/** 세 목록 화면에서 접근 기록으로 가는 줄. */
@Composable
internal fun AccessLogRow(modifier: Modifier = Modifier, onClick: () -> Unit) {
    ItemRow(stringResource(R.string.vault_log_title), null, modifier, onClick)
}

@Composable
private fun Form(content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = PickleTheme.spacing.screenHorizontal),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
        content = content,
    )
}

@Composable
private fun ItemRow(title: String, subtitle: String?, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Column(
        modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget).clickable(role = Role.Button, onClick = onClick).padding(vertical = PickleTheme.spacing.md),
    ) {
        Text(title, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
        subtitle?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
    }
}

/** 한 항목의 저장·삭제. 끝나면 [onDone]. */
private class ItemActions(private val vault: Vault, private val scope: kotlinx.coroutines.CoroutineScope, private val onDone: () -> Unit) {
    var busy by mutableStateOf(false)
        private set
    var error by mutableStateOf<VaultError?>(null)
        private set

    fun run(action: suspend () -> VaultError?) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            val result = action()
            busy = false
            error = result
            when (result) {
                null -> onDone()
                VaultError.NoKey -> vault.openSetup()
                else -> Unit
            }
        }
    }
}

@Composable
private fun rememberItemActions(vault: Vault, onDone: () -> Unit): ItemActions {
    val scope = rememberCoroutineScope()
    return remember { ItemActions(vault, scope, onDone) }
}

@Composable
private fun ItemError(error: VaultError?) {
    error?.takeIf { it != VaultError.NoKey }?.let { VaultErrorText(it, R.string.vault_save_failed) }
}

/** 되돌릴 수 없는 지우기: 눌러서 확인창, 확인하면 [onConfirm]. */
@Composable
private fun DeleteButton(label: Int, question: String, enabled: Boolean, onConfirm: () -> Unit) {
    var confirming by remember { mutableStateOf(false) }
    TextButton(onClick = { confirming = true }, enabled = enabled, modifier = Modifier.fillMaxWidth()) {
        Text(stringResource(label), color = MaterialTheme.colorScheme.error)
    }
    if (confirming) {
        AlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text(question) },
            text = { Text(stringResource(R.string.vault_irreversible)) },
            confirmButton = {
                TextButton(onClick = { confirming = false; onConfirm() }) { Text(stringResource(label), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirming = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}

@Composable
private fun AddCard(vault: Vault, onDone: () -> Unit) {
    val card = remember { CardFieldsState() }
    val actions = rememberItemActions(vault, onDone)
    CardFields(card, !actions.busy)
    ItemError(actions.error)
    Button(onClick = { actions.run { vault.saveCard(null, card.input()) } }, enabled = !actions.busy && card.filled, modifier = Modifier.fillMaxWidth()) {
        Text(stringResource(R.string.vault_update))
    }
}

@Composable
private fun CardDetail(vault: Vault, item: VaultItemView, onDone: () -> Unit) {
    val actions = rememberItemActions(vault, onDone)
    val name = stringResource(R.string.vault_card_tail, item.card?.last4.orEmpty())
    Text(name, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
    item.card?.let {
        Text(it.exp, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(it.holder, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    ItemError(actions.error)
    DeleteButton(R.string.vault_card_delete, stringResource(R.string.vault_card_delete_confirm, item.card?.last4.orEmpty()), !actions.busy) {
        actions.run { vault.deleteItem(item.id) }
    }
}

/** 쓰이는 곳의 목록과 「사이트 추가」·「지우기」. */
@Composable
private fun SiteEditor(sites: List<String>, enabled: Boolean, onChange: (List<String>) -> Unit) {
    var input by remember { mutableStateOf("") }
    Text(stringResource(R.string.vault_sites), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurface)
    for (site in sites) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(site, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
            TextButton(onClick = { onChange(sites - site) }, enabled = enabled) { Text(stringResource(R.string.vault_site_remove)) }
        }
    }
    if (sites.size < MAX_SITES) {
        SecureField(input, { input = it }, stringResource(R.string.vault_site), keyboardType = KeyboardType.Uri, enabled = enabled)
        val site = siteOf(input)
        TextButton(
            onClick = {
                site?.let { onChange((sites + it).distinct()) }
                input = ""
            },
            enabled = enabled && site != null,
        ) { Text(stringResource(R.string.vault_site_add)) }
    }
}

@Composable
private fun AddSecret(vault: Vault, onDone: () -> Unit) {
    var label by remember { mutableStateOf("") }
    var value by remember { mutableStateOf("") }
    var sites by remember { mutableStateOf(emptyList<String>()) }
    var allowPlain by remember { mutableStateOf(false) }
    val actions = rememberItemActions(vault, onDone)
    SecureField(label, { label = it }, stringResource(R.string.vault_secret_label), enabled = !actions.busy)
    SecureField(value, { value = it }, stringResource(R.string.vault_value), secret = true, enabled = !actions.busy)
    SiteEditor(sites, !actions.busy) { sites = it }
    AllowPlainRow(allowPlain, !actions.busy) { allowPlain = it }
    ItemError(actions.error)
    Button(
        onClick = { actions.run { vault.saveSecret(null, label, value, sites, allowPlain) } },
        enabled = !actions.busy && label.isNotBlank() && value.isNotEmpty() && sites.isNotEmpty(),
        modifier = Modifier.fillMaxWidth(),
    ) { Text(stringResource(R.string.vault_update)) }
}

@Composable
private fun SecretDetail(vault: Vault, item: VaultItemView, onDone: () -> Unit) {
    var sites by remember(item.id) { mutableStateOf(item.sites.orEmpty()) }
    var allowPlain by remember(item.id) { mutableStateOf(item.allowPlain) }
    var revealed by remember(item.id) { mutableStateOf<String?>(null) }
    var revealError by remember(item.id) { mutableStateOf<VaultError?>(null) }
    val actions = rememberItemActions(vault, onDone)
    val scope = rememberCoroutineScope()
    val label = item.label.orEmpty()

    Text(label, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
    revealed?.let { Text(it, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface) }
        ?: TextButton(onClick = {
            scope.launch {
                when (val r = vault.reveal(item)) {
                    is VaultResult.Ok -> revealed = r.value
                    is VaultResult.Failed -> revealError = r.error
                }
            }
        }) { Text(stringResource(R.string.vault_reveal)) }
    revealError?.let { VaultErrorText(it, R.string.vault_load_failed) }
    SiteEditor(sites, !actions.busy) { sites = it }
    AllowPlainRow(allowPlain, !actions.busy) { allowPlain = it }
    ItemError(actions.error)
    Button(
        onClick = { actions.run { vault.updateSecret(item, sites, allowPlain) } },
        enabled = !actions.busy && sites.isNotEmpty() && (sites != item.sites || allowPlain != item.allowPlain),
        modifier = Modifier.fillMaxWidth(),
    ) { Text(stringResource(R.string.vault_update)) }
    DeleteButton(R.string.vault_secret_delete, stringResource(R.string.vault_secret_delete_confirm, label), !actions.busy) {
        actions.run { vault.deleteItem(item.id) }
    }
}

package app.pickleclone.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import app.pickleclone.designsystem.AddButton
import app.pickleclone.designsystem.BottomDock
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.Chevron
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.SwitchRow
import app.pickleclone.designsystem.Text
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.vault_admin_can_see
import app.pickleclone.ui.resources.vault_card_add
import app.pickleclone.ui.resources.vault_card_delete
import app.pickleclone.ui.resources.vault_card_delete_confirm
import app.pickleclone.ui.resources.vault_card_expired_on
import app.pickleclone.ui.resources.vault_card_expiry
import app.pickleclone.ui.resources.vault_card_holder
import app.pickleclone.ui.resources.vault_card_tail
import app.pickleclone.ui.resources.vault_card_zip
import app.pickleclone.ui.resources.vault_info_add
import app.pickleclone.ui.resources.vault_info_delete
import app.pickleclone.ui.resources.vault_info_delete_confirm
import app.pickleclone.ui.resources.vault_info_empty
import app.pickleclone.ui.resources.vault_info_label
import app.pickleclone.ui.resources.vault_info_label_missing
import app.pickleclone.ui.resources.vault_info_value
import app.pickleclone.ui.resources.vault_irreversible
import app.pickleclone.ui.resources.vault_load_failed
import app.pickleclone.ui.resources.vault_log_title
import app.pickleclone.ui.resources.vault_only_sites
import app.pickleclone.ui.resources.vault_payments_empty
import app.pickleclone.ui.resources.vault_reveal
import app.pickleclone.ui.resources.vault_save_failed
import app.pickleclone.ui.resources.vault_secret_add
import app.pickleclone.ui.resources.vault_secret_delete
import app.pickleclone.ui.resources.vault_secret_delete_confirm
import app.pickleclone.ui.resources.vault_secret_label
import app.pickleclone.ui.resources.vault_secret_label_long
import app.pickleclone.ui.resources.vault_secret_label_missing
import app.pickleclone.ui.resources.vault_secrets_empty
import app.pickleclone.ui.resources.vault_site
import app.pickleclone.ui.resources.vault_site_add
import app.pickleclone.ui.resources.vault_site_remove
import app.pickleclone.ui.resources.vault_site_remove_note
import app.pickleclone.ui.resources.vault_site_wrong
import app.pickleclone.ui.resources.vault_sites
import app.pickleclone.ui.resources.vault_sites_missing
import app.pickleclone.ui.resources.vault_update
import app.pickleclone.ui.resources.vault_value
import app.pickleclone.ui.resources.vault_value_hidden
import app.pickleclone.ui.resources.vault_value_missing
import app.pickleclone.ui.resources.vault_value_wrong
import app.pickleclone.ui.resources.vault_wallet_connect
import app.pickleclone.ui.resources.vault_wallet_connect_failed
import app.pickleclone.ui.resources.vault_wallet_connected
import app.pickleclone.vault.KeyState
import app.pickleclone.vault.SetupSubject
import app.pickleclone.vault.Vault
import app.pickleclone.vault.VaultError
import app.pickleclone.vault.VaultItemView
import app.pickleclone.vault.VaultResult
import app.pickleclone.vault.VaultValues
import app.pickleclone.vault.WalletView
import app.pickleclone.vault.siteOf
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource

/** 새로 넣는 화면을 여는 `editing` 값. 서버의 id 와 겹치지 않는다. */
const val NEW_ITEM = "new"
private const val MAX_SITES = 8

/** 「연결된 결제 수단」. [editing] 은 연 항목의 id 나 [NEW_ITEM]. */
@Composable
fun PaymentMethods(vault: Vault, editing: String?, onEdit: (String?) -> Unit) {
    var walletConnected by remember { mutableStateOf(false) }
    VaultItemList(
        vault = vault,
        kind = "card",
        subject = SetupSubject.CARD,
        editing = editing,
        onEdit = onEdit,
        empty = Res.string.vault_payments_empty,
        add = Res.string.vault_card_add,
        title = { item -> stringResource(Res.string.vault_card_tail, item.card?.last4.orEmpty()) },
        subtitle = { item -> item.card?.let { expiryText(vault, it.exp) } },
        newItem = { done -> AddCard(vault, done) },
        openItem = { item, done -> CardDetail(vault, item, done) },
        header = { WalletRow(vault) { walletConnected = it } },
        showEmpty = !walletConnected,
        banner = true,
    )
}

/** 외부 간편결제. 서버에 구현이 있을 때만 보인다. 카드 번호는 그 서비스에만 있다. */
@Composable
private fun WalletRow(vault: Vault, onConnected: (Boolean) -> Unit) {
    val scope = rememberCoroutineScope()
    val uris = LocalUriHandler.current
    var attempt by remember { mutableIntStateOf(0) }
    var wallet by remember { mutableStateOf<WalletView?>(null) }
    var failed by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(attempt) { wallet = vault.wallet() }
    // 바깥에서 연결을 마치고 돌아오면 다시 읽는다.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { attempt++ }
    val shown = wallet ?: return
    SideEffect { onConnected(shown.connected) }
    ListRow(
        shown.name,
        detail = when {
            shown.connected -> stringResource(Res.string.vault_wallet_connected)
            failed -> stringResource(Res.string.vault_wallet_connect_failed)
            else -> null
        },
        trailing = if (shown.connected) null else {
            {
                TextButton(
                    enabled = !busy,
                    onClick = {
                        busy = true
                        failed = false
                        scope.launch {
                            val started = vault.connectWallet()
                            val url = started?.url
                            failed = started == null || (url != null && runCatching { uris.openUri(url) }.isFailure)
                            busy = false
                            attempt++
                        }
                    },
                ) { Text(stringResource(Res.string.vault_wallet_connect)) }
            }
        },
    )
}

@Composable
private fun expiryText(vault: Vault, expiry: String): String =
    if (vault.isExpired(expiry)) stringResource(Res.string.vault_card_expired_on, expiry) else expiry

/** 「추가 비밀 정보」. */
@Composable
fun SecretItems(vault: Vault, editing: String?, onEdit: (String?) -> Unit) {
    VaultItemList(
        vault = vault,
        kind = "secret",
        subject = SetupSubject.SECRET,
        editing = editing,
        onEdit = onEdit,
        empty = Res.string.vault_secrets_empty,
        add = Res.string.vault_secret_add,
        title = { item -> item.label.orEmpty() },
        subtitle = { item -> item.sites?.joinToString(" · ") },
        newItem = { done -> AddSecret(vault, done) },
        openItem = { item, done -> SecretDetail(vault, item, done) },
    )
}

/** 「개인 정보」: 주소·전화번호. */
@Composable
fun PersonalInfo(vault: Vault, editing: String?, onEdit: (String?) -> Unit) {
    VaultItemList(
        vault = vault,
        kind = "info",
        subject = SetupSubject.SECRET,
        editing = editing,
        onEdit = onEdit,
        empty = Res.string.vault_info_empty,
        add = Res.string.vault_info_add,
        title = { item -> item.label.orEmpty() },
        subtitle = { null },
        newItem = { done -> AddInfo(vault, done) },
        openItem = { item, done -> InfoDetail(vault, item, done) },
    )
}

@Composable
private fun VaultItemList(
    vault: Vault,
    kind: String,
    subject: SetupSubject,
    editing: String?,
    onEdit: (String?) -> Unit,
    empty: StringResource,
    add: StringResource,
    title: @Composable (VaultItemView) -> String,
    subtitle: @Composable (VaultItemView) -> String?,
    newItem: @Composable (done: () -> Unit) -> Unit,
    openItem: @Composable (VaultItemView, done: () -> Unit) -> Unit,
    header: @Composable () -> Unit = {},
    showEmpty: Boolean = true,
    banner: Boolean = false,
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
        if (status is VaultResult.Ok && status.value.key != KeyState.Ready) vault.openSetup(subject)
    }
    SecureScreen()
    if (editing == ACCESS_LOG) return AccessLogScreen(vault)
    Box(Modifier.fillMaxSize()) {
        when (val s = items) {
            null -> Progress(Modifier.align(Alignment.Center))
            is VaultResult.Failed -> LoadFailed(stringResource(vaultMessage(s.error, Res.string.vault_load_failed)), { items = null; attempt++ })
            is VaultResult.Ok -> {
                val done = { onEdit(null) }
                val item = s.value.firstOrNull { it.id == editing }
                when {
                    editing == NEW_ITEM -> KeyGate(vault, subject, Modifier.padding(PickleTheme.spacing.screenHorizontal)) { newItem(done) }
                    item != null -> KeyGate(vault, subject, Modifier.padding(PickleTheme.spacing.screenHorizontal)) { openItem(item, done) }
                    else -> Form {
                        if (banner) AccessBanner(vault) { onEdit(ACCESS_LOG) }
                        header()
                        if (s.value.isEmpty() && showEmpty) {
                            Text(
                                stringResource(empty),
                                Modifier.fillMaxWidth().padding(vertical = PickleTheme.spacing.xxxl),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                textAlign = TextAlign.Center,
                                style = MaterialTheme.typography.bodyMedium,
                            )
                        }
                        for (row in s.value) ListRow(title(row), detail = subtitle(row), onClick = { onEdit(row.id) }, trailing = { Chevron() })
                        KeyGate(vault, subject, Modifier.padding(PickleTheme.spacing.screenHorizontal)) {
                            AddButton(stringResource(add), { onEdit(NEW_ITEM) })
                        }
                        if (!banner) AccessLogRow { onEdit(ACCESS_LOG) }
                        AdminNote()
                    }
                }
            }
        }
    }
}

/** 비밀 정보·개인 정보 화면에서 접근 기록으로 가는 줄. */
@Composable
internal fun AccessLogRow(onClick: () -> Unit) {
    ListRow(stringResource(Res.string.vault_log_title), onClick = onClick, trailing = { Chevron() })
}

@Composable
fun AdminNote() {
    Text(
        stringResource(Res.string.vault_admin_can_see),
        Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodySmall,
    )
}

@Composable
private fun Form(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(modifier.fillMaxSize().verticalScroll(rememberScrollState()), content = content)
}

/** 화면 좌우 여백 안의 입력·글 묶음. 줄·구역 제목은 스스로 여백을 둔다. */
@Composable
private fun Padded(content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
        content = content,
    )
}

/** 한 항목의 저장·삭제. 끝나면 [onDone]. */
private class ItemActions(
    private val vault: Vault,
    private val scope: kotlinx.coroutines.CoroutineScope,
    private val subject: SetupSubject,
    private val onDone: () -> Unit,
) {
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
                VaultError.NoKey -> vault.openSetup(subject)
                else -> Unit
            }
        }
    }
}

@Composable
private fun rememberItemActions(vault: Vault, subject: SetupSubject, onDone: () -> Unit): ItemActions {
    val scope = rememberCoroutineScope()
    return remember { ItemActions(vault, scope, subject, onDone) }
}

@Composable
private fun ItemError(error: VaultError?) {
    error?.takeIf { it != VaultError.NoKey }?.let { VaultErrorText(it, Res.string.vault_save_failed) }
}

/** 되돌릴 수 없는 지우기: 눌러서 확인창, 확인하면 [onConfirm]. */
@Composable
private fun DeleteButton(label: StringResource, question: String, enabled: Boolean, onConfirm: () -> Unit) {
    var confirming by remember { mutableStateOf(false) }
    PickleButton(stringResource(label), { confirming = true }, Modifier.fillMaxWidth(), ButtonKind.TextDanger, enabled)
    if (confirming) {
        PickleConfirmDialog(
            title = question,
            confirm = stringResource(label),
            onConfirm = { confirming = false; onConfirm() },
            onDismiss = { confirming = false },
            message = stringResource(Res.string.vault_irreversible),
            dismiss = stringResource(Res.string.cancel),
            danger = true,
        )
    }
}

@Composable
private fun AddCard(vault: Vault, onDone: () -> Unit) {
    val card = remember { CardFieldsState() }
    val actions = rememberItemActions(vault, SetupSubject.CARD, onDone)
    Column(Modifier.fillMaxSize()) {
        Form(Modifier.weight(1f)) {
            Padded {
                CardFields(card, vault, !actions.busy)
                ItemError(actions.error)
            }
        }
        BottomDock {
            PickleButton(
                stringResource(Res.string.vault_update),
                {
                    card.checked = true
                    if (vault.cardProblems(card.input()).isEmpty()) actions.run { card.note(vault.saveCard(null, card.input())) }
                },
                Modifier.fillMaxWidth(),
                enabled = !actions.busy,
            )
        }
    }
}

@Composable
private fun CardDetail(vault: Vault, item: VaultItemView, onDone: () -> Unit) {
    val actions = rememberItemActions(vault, SetupSubject.CARD, onDone)
    val name = stringResource(Res.string.vault_card_tail, item.card?.last4.orEmpty())
    Form {
        Padded { Text(name, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface) }
        item.card?.let {
            val rows = listOf(stringResource(Res.string.vault_card_expiry) to expiryText(vault, it.exp), stringResource(Res.string.vault_card_holder) to it.holder) + listOfNotNull(it.zip?.let { zip -> stringResource(Res.string.vault_card_zip) to zip })
            Padded {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                LabelValues(rows)
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            }
        }
        Padded {
            ItemError(actions.error)
            DeleteButton(Res.string.vault_card_delete, stringResource(Res.string.vault_card_delete_confirm, item.card?.last4.orEmpty()), !actions.busy) {
                actions.run { vault.deleteItem(item.id) }
            }
        }
    }
}

@Composable
private fun Value(text: String) {
    Text(text, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** 쓰이는 곳의 목록과 아직 더하지 않고 적어 둔 사이트. */
internal class SitesState(initial: List<String>, restricted: Boolean = true, val keepLast: Boolean = false) {
    var added by mutableStateOf(initial)
    var input by mutableStateOf("")

    /** 「특정 사이트에서만 사용」. */
    var restricted by mutableStateOf(restricted)

    /** 저장할 사이트: 적어 둔 것이 바르면 함께 넣는다. 스위치를 끄면 비운다. */
    val all: List<String> get() = if (!restricted) emptyList() else siteOf(input)?.let { (added + it).distinct() } ?: added

    /** 저장할 수 없는 까닭. */
    val problem: StringResource?
        get() = when {
            !restricted -> null
            input.isNotBlank() && siteOf(input) == null -> Res.string.vault_site_wrong
            all.isEmpty() -> Res.string.vault_sites_missing
            else -> null
        }

    fun commit() {
        added = all
        input = ""
    }
}

/** 「특정 사이트에서만 사용」과, 켠 동안의 사이트 목록. */
@Composable
internal fun SiteEditor(state: SitesState, enabled: Boolean, error: StringResource?) {
    SwitchRow(stringResource(Res.string.vault_only_sites), checked = state.restricted, onCheckedChange = { state.restricted = it }, enabled = enabled)
    if (!state.restricted) return
    SectionTitle(stringResource(Res.string.vault_sites))
    for (site in state.added) {
        if (state.keepLast && state.added.size == 1) ListRow(site)
        else ListRow(site, trailing = { PickleButton(stringResource(Res.string.vault_site_remove), { state.added -= site }, kind = ButtonKind.TextDanger, enabled = enabled) })
    }
    Padded {
        if (state.added.isNotEmpty()) Text(stringResource(Res.string.vault_site_remove_note), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (state.added.size < MAX_SITES) {
            SecureField(state.input, { state.input = it }, stringResource(Res.string.vault_site), keyboardType = KeyboardType.Uri, enabled = enabled, error = error?.let { stringResource(it) })
            PickleButton(
                stringResource(Res.string.vault_site_add), state::commit, Modifier.fillMaxWidth(), ButtonKind.Outline,
                enabled = enabled && siteOf(state.input) != null, icon = PickleIcons.Add,
            )
        }
    }
}

private const val LABEL_MAX = 80

@Composable
private fun AddSecret(vault: Vault, onDone: () -> Unit) {
    var label by remember { mutableStateOf("") }
    var value by remember { mutableStateOf("") }
    val sites = remember { SitesState(emptyList()) }
    var allowPlain by remember { mutableStateOf(false) }
    var checked by remember { mutableStateOf(false) }
    val actions = rememberItemActions(vault, SetupSubject.SECRET, onDone)
    val labelProblem = when {
        label.isBlank() -> Res.string.vault_secret_label_missing
        label.trim().length > LABEL_MAX -> Res.string.vault_secret_label_long
        else -> null
    }
    val valueProblem = when {
        value.isEmpty() -> Res.string.vault_value_missing
        !VaultValues.isStoredValue(value) -> Res.string.vault_value_wrong
        else -> null
    }
    Column(Modifier.fillMaxSize()) {
        Form(Modifier.weight(1f)) {
            Padded {
                SecureField(label, { label = it }, stringResource(Res.string.vault_secret_label), enabled = !actions.busy, error = labelProblem?.takeIf { checked }?.let { stringResource(it) })
                SecureField(value, { value = it }, stringResource(Res.string.vault_value), secret = true, enabled = !actions.busy, error = valueProblem?.takeIf { checked }?.let { stringResource(it) })
            }
            SiteEditor(sites, !actions.busy, sites.problem?.takeIf { checked })
            Padded {
                AllowPlainRow(allowPlain, !actions.busy) { allowPlain = it }
                ItemError(actions.error)
            }
        }
        BottomDock {
            PickleButton(
                stringResource(Res.string.vault_update),
                {
                    checked = true
                    if (labelProblem == null && valueProblem == null && sites.problem == null) {
                        sites.commit()
                        actions.run { vault.saveSecret(null, label, value, sites.added, allowPlain) }
                    }
                },
                Modifier.fillMaxWidth(),
                enabled = !actions.busy,
            )
        }
    }
}

@Composable
private fun SecretDetail(vault: Vault, item: VaultItemView, onDone: () -> Unit) {
    val sites = remember(item.id) { SitesState(item.sites.orEmpty(), restricted = !item.sites.isNullOrEmpty()) }
    var checked by remember(item.id) { mutableStateOf(false) }
    var allowPlain by remember(item.id) { mutableStateOf(item.allowPlain) }
    val actions = rememberItemActions(vault, SetupSubject.SECRET, onDone)
    val label = item.label.orEmpty()

    Form {
        Padded { Text(label, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface) }
        RevealRow(vault, item)
        SiteEditor(sites, !actions.busy, sites.problem?.takeIf { checked })
        Padded {
            AllowPlainRow(allowPlain, !actions.busy) { allowPlain = it }
            ItemError(actions.error)
            PickleButton(
                stringResource(Res.string.vault_update),
                {
                    checked = true
                    if (sites.problem == null) {
                        sites.commit()
                        actions.run { vault.updateSecret(item, sites.added, allowPlain) }
                    }
                },
                Modifier.fillMaxWidth(),
                enabled = !actions.busy && (sites.all != item.sites.orEmpty() || sites.restricted && sites.input.isNotBlank() || sites.restricted == item.sites.isNullOrEmpty() || allowPlain != item.allowPlain),
            )
            DeleteButton(Res.string.vault_secret_delete, stringResource(Res.string.vault_secret_delete_confirm, label), !actions.busy) {
                actions.run { vault.deleteItem(item.id) }
            }
        }
    }
}

/** 가린 값과 「보기」. 누를 때마다 기기 암호·생체 인증을 거친다. */
@Composable
private fun RevealRow(vault: Vault, item: VaultItemView) {
    var asking by remember(item.id) { mutableStateOf(false) }
    var revealed by remember(item.id) { mutableStateOf<String?>(null) }
    var error by remember(item.id) { mutableStateOf<VaultError?>(null) }
    val scope = rememberCoroutineScope()
    val shown = revealed
    if (shown != null) {
        ListRow(shown)
    } else {
        ListRow(stringResource(Res.string.vault_value_hidden), trailing = {
            PickleButton(stringResource(Res.string.vault_reveal), { asking = true }, kind = ButtonKind.Text)
        })
    }
    if (asking) {
        LocalDeviceUnlock.current.Prompt(stringResource(Res.string.vault_reveal)) { unlocked ->
            asking = false
            if (unlocked) {
                scope.launch {
                    when (val r = vault.reveal(item)) {
                        is VaultResult.Ok -> revealed = r.value
                        is VaultResult.Failed -> error = r.error
                    }
                }
            }
        }
    }
    error?.let { Padded { VaultErrorText(it, Res.string.vault_load_failed) } }
}

@Composable
private fun AddInfo(vault: Vault, onDone: () -> Unit) {
    var label by remember { mutableStateOf("") }
    var value by remember { mutableStateOf("") }
    var checked by remember { mutableStateOf(false) }
    val actions = rememberItemActions(vault, SetupSubject.SECRET, onDone)
    val labelProblem = when {
        label.isBlank() -> Res.string.vault_info_label_missing
        label.trim().length > LABEL_MAX -> Res.string.vault_secret_label_long
        else -> null
    }
    val valueProblem = when {
        value.isEmpty() -> Res.string.vault_value_missing
        !VaultValues.isStoredValue(value) -> Res.string.vault_value_wrong
        else -> null
    }
    Column(Modifier.fillMaxSize()) {
        Form(Modifier.weight(1f)) {
            Padded {
                SecureField(label, { label = it }, stringResource(Res.string.vault_info_label), enabled = !actions.busy, error = labelProblem?.takeIf { checked }?.let { stringResource(it) })
                SecureField(value, { value = it }, stringResource(Res.string.vault_info_value), enabled = !actions.busy, error = valueProblem?.takeIf { checked }?.let { stringResource(it) })
                ItemError(actions.error)
            }
        }
        BottomDock {
            PickleButton(
                stringResource(Res.string.vault_update),
                {
                    checked = true
                    if (labelProblem == null && valueProblem == null) actions.run { vault.saveInfo(label, value) }
                },
                Modifier.fillMaxWidth(),
                enabled = !actions.busy,
            )
        }
    }
}

@Composable
private fun InfoDetail(vault: Vault, item: VaultItemView, onDone: () -> Unit) {
    val actions = rememberItemActions(vault, SetupSubject.SECRET, onDone)
    val label = item.label.orEmpty()
    Form {
        Padded { Text(label, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface) }
        RevealRow(vault, item)
        Padded {
            ItemError(actions.error)
            DeleteButton(Res.string.vault_info_delete, stringResource(Res.string.vault_info_delete_confirm, label), !actions.busy) {
                actions.run { vault.deleteItem(item.id) }
            }
        }
    }
}

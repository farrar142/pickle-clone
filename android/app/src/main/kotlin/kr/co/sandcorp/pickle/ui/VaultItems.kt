package kr.co.sandcorp.pickle.ui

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
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.AddButton
import kr.co.sandcorp.pickle.designsystem.BottomDock
import kr.co.sandcorp.pickle.designsystem.ButtonKind
import kr.co.sandcorp.pickle.designsystem.Chevron
import kr.co.sandcorp.pickle.designsystem.ListRow
import kr.co.sandcorp.pickle.designsystem.LoadFailed
import kr.co.sandcorp.pickle.designsystem.PickleButton
import kr.co.sandcorp.pickle.designsystem.PickleConfirmDialog
import kr.co.sandcorp.pickle.designsystem.PickleIcons
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Progress
import kr.co.sandcorp.pickle.designsystem.SectionTitle
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.vault.KeyState
import kr.co.sandcorp.pickle.vault.SetupSubject
import kr.co.sandcorp.pickle.vault.Vault
import kr.co.sandcorp.pickle.vault.VaultError
import kr.co.sandcorp.pickle.vault.VaultItemView
import kr.co.sandcorp.pickle.vault.VaultResult
import kr.co.sandcorp.pickle.vault.VaultValues
import kr.co.sandcorp.pickle.vault.siteOf

/** 새로 넣는 화면을 여는 `editing` 값. 서버의 id 와 겹치지 않는다. */
internal const val NEW_ITEM = "new"
private const val MAX_SITES = 8

/** 「연결된 결제 수단」. [editing] 은 연 항목의 id 나 [NEW_ITEM]. */
@Composable
internal fun PaymentMethods(vault: Vault, editing: String?, onEdit: (String?) -> Unit) {
    VaultItemList(
        vault = vault,
        kind = "card",
        subject = SetupSubject.CARD,
        editing = editing,
        onEdit = onEdit,
        empty = R.string.vault_payments_empty,
        add = R.string.vault_card_add,
        title = { item -> stringResource(R.string.vault_card_tail, item.card?.last4.orEmpty()) },
        subtitle = { item -> item.card?.let { expiryText(vault, it.exp) } },
        newItem = { done -> AddCard(vault, done) },
        openItem = { item, done -> CardDetail(vault, item, done) },
    )
}

@Composable
private fun expiryText(vault: Vault, expiry: String): String =
    if (vault.isExpired(expiry)) stringResource(R.string.vault_card_expired_on, expiry) else expiry

/** 「추가 비밀 정보」. */
@Composable
internal fun SecretItems(vault: Vault, editing: String?, onEdit: (String?) -> Unit) {
    VaultItemList(
        vault = vault,
        kind = "secret",
        subject = SetupSubject.SECRET,
        editing = editing,
        onEdit = onEdit,
        empty = R.string.vault_secrets_empty,
        add = R.string.vault_secret_add,
        title = { item -> item.label.orEmpty() },
        subtitle = { item -> item.sites?.joinToString(" · ") },
        newItem = { done -> AddSecret(vault, done) },
        openItem = { item, done -> SecretDetail(vault, item, done) },
    )
}

@Composable
private fun VaultItemList(
    vault: Vault,
    kind: String,
    subject: SetupSubject,
    editing: String?,
    onEdit: (String?) -> Unit,
    empty: Int,
    add: Int,
    title: @Composable (VaultItemView) -> String,
    subtitle: @Composable (VaultItemView) -> String?,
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
        if (status is VaultResult.Ok && status.value.key != KeyState.Ready) vault.openSetup(subject)
    }
    SecureScreen()
    if (editing == ACCESS_LOG) return AccessLogScreen(vault)
    Box(Modifier.fillMaxSize()) {
        when (val s = items) {
            null -> Progress(Modifier.align(Alignment.Center))
            is VaultResult.Failed -> LoadFailed(stringResource(vaultMessage(s.error, R.string.vault_load_failed)), { items = null; attempt++ })
            is VaultResult.Ok -> {
                val done = { onEdit(null) }
                val item = s.value.firstOrNull { it.id == editing }
                when {
                    editing == NEW_ITEM -> KeyGate(vault, subject, Modifier.padding(PickleTheme.spacing.screenHorizontal)) { newItem(done) }
                    item != null -> KeyGate(vault, subject, Modifier.padding(PickleTheme.spacing.screenHorizontal)) { openItem(item, done) }
                    else -> Form {
                        if (s.value.isEmpty()) {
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
                        AccessLogRow { onEdit(ACCESS_LOG) }
                        AdminNote()
                    }
                }
            }
        }
    }
}

/** 세 목록 화면에서 접근 기록으로 가는 줄. */
@Composable
internal fun AccessLogRow(onClick: () -> Unit) {
    ListRow(stringResource(R.string.vault_log_title), onClick = onClick, trailing = { Chevron() })
}

@Composable
internal fun AdminNote() {
    Text(
        stringResource(R.string.vault_admin_can_see),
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
    error?.takeIf { it != VaultError.NoKey }?.let { VaultErrorText(it, R.string.vault_save_failed) }
}

/** 되돌릴 수 없는 지우기: 눌러서 확인창, 확인하면 [onConfirm]. */
@Composable
private fun DeleteButton(label: Int, question: String, enabled: Boolean, onConfirm: () -> Unit) {
    var confirming by remember { mutableStateOf(false) }
    PickleButton(stringResource(label), { confirming = true }, Modifier.fillMaxWidth(), ButtonKind.TextDanger, enabled)
    if (confirming) {
        PickleConfirmDialog(
            title = question,
            confirm = stringResource(label),
            onConfirm = { confirming = false; onConfirm() },
            onDismiss = { confirming = false },
            message = stringResource(R.string.vault_irreversible),
            dismiss = stringResource(R.string.cancel),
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
                stringResource(R.string.vault_update),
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
    val name = stringResource(R.string.vault_card_tail, item.card?.last4.orEmpty())
    Form {
        Padded { Text(name, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface) }
        item.card?.let {
            val rows = listOf(stringResource(R.string.vault_card_expiry) to expiryText(vault, it.exp), stringResource(R.string.vault_card_holder) to it.holder)
            Padded {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                LabelValues(rows)
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            }
        }
        Padded {
            ItemError(actions.error)
            DeleteButton(R.string.vault_card_delete, stringResource(R.string.vault_card_delete_confirm, item.card?.last4.orEmpty()), !actions.busy) {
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
private class SitesState(initial: List<String>) {
    var added by mutableStateOf(initial)
    var input by mutableStateOf("")

    /** 저장할 사이트: 적어 둔 것이 바르면 함께 넣는다. */
    val all: List<String> get() = siteOf(input)?.let { (added + it).distinct() } ?: added

    /** 저장할 수 없는 까닭. */
    val problem: Int?
        get() = when {
            input.isNotBlank() && siteOf(input) == null -> R.string.vault_site_wrong
            all.isEmpty() -> R.string.vault_sites_missing
            else -> null
        }

    fun commit() {
        added = all
        input = ""
    }
}

/** 쓰이는 곳의 목록과 「사이트 추가」·「목록에서 빼기」. */
@Composable
private fun SiteEditor(state: SitesState, enabled: Boolean, error: Int?) {
    SectionTitle(stringResource(R.string.vault_sites))
    for (site in state.added) {
        ListRow(site, trailing = { PickleButton(stringResource(R.string.vault_site_remove), { state.added -= site }, kind = ButtonKind.TextDanger, enabled = enabled) })
    }
    Padded {
        if (state.added.isNotEmpty()) Text(stringResource(R.string.vault_site_remove_note), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (state.added.size < MAX_SITES) {
            SecureField(state.input, { state.input = it }, stringResource(R.string.vault_site), keyboardType = KeyboardType.Uri, enabled = enabled, error = error?.let { stringResource(it) })
            PickleButton(
                stringResource(R.string.vault_site_add), state::commit, Modifier.fillMaxWidth(), ButtonKind.Outline,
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
        label.isBlank() -> R.string.vault_secret_label_missing
        label.trim().length > LABEL_MAX -> R.string.vault_secret_label_long
        else -> null
    }
    val valueProblem = when {
        value.isEmpty() -> R.string.vault_value_missing
        !VaultValues.isStoredValue(value) -> R.string.vault_value_wrong
        else -> null
    }
    Column(Modifier.fillMaxSize()) {
        Form(Modifier.weight(1f)) {
            Padded {
                SecureField(label, { label = it }, stringResource(R.string.vault_secret_label), enabled = !actions.busy, error = labelProblem?.takeIf { checked }?.let { stringResource(it) })
                SecureField(value, { value = it }, stringResource(R.string.vault_value), secret = true, enabled = !actions.busy, error = valueProblem?.takeIf { checked }?.let { stringResource(it) })
            }
            SiteEditor(sites, !actions.busy, sites.problem?.takeIf { checked })
            Padded {
                AllowPlainRow(allowPlain, !actions.busy) { allowPlain = it }
                ItemError(actions.error)
            }
        }
        BottomDock {
            PickleButton(
                stringResource(R.string.vault_update),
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
    val sites = remember(item.id) { SitesState(item.sites.orEmpty()) }
    var checked by remember(item.id) { mutableStateOf(false) }
    var allowPlain by remember(item.id) { mutableStateOf(item.allowPlain) }
    var revealed by remember(item.id) { mutableStateOf<String?>(null) }
    var revealError by remember(item.id) { mutableStateOf<VaultError?>(null) }
    val actions = rememberItemActions(vault, SetupSubject.SECRET, onDone)
    val scope = rememberCoroutineScope()
    val label = item.label.orEmpty()

    Form {
        Padded { Text(label, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface) }
        val shown = revealed
        if (shown != null) {
            ListRow(shown)
        } else {
            ListRow(stringResource(R.string.vault_value_hidden), trailing = {
                PickleButton(
                    stringResource(R.string.vault_reveal),
                    {
                        scope.launch {
                            when (val r = vault.reveal(item)) {
                                is VaultResult.Ok -> revealed = r.value
                                is VaultResult.Failed -> revealError = r.error
                            }
                        }
                    },
                    kind = ButtonKind.Text,
                )
            })
        }
        revealError?.let { error -> Padded { VaultErrorText(error, R.string.vault_load_failed) } }
        SiteEditor(sites, !actions.busy, sites.problem?.takeIf { checked })
        Padded {
            AllowPlainRow(allowPlain, !actions.busy) { allowPlain = it }
            ItemError(actions.error)
            PickleButton(
                stringResource(R.string.vault_update),
                {
                    checked = true
                    if (sites.problem == null) {
                        sites.commit()
                        actions.run { vault.updateSecret(item, sites.added, allowPlain) }
                    }
                },
                Modifier.fillMaxWidth(),
                enabled = !actions.busy && (sites.added != item.sites || sites.input.isNotBlank() || allowPlain != item.allowPlain),
            )
            DeleteButton(R.string.vault_secret_delete, stringResource(R.string.vault_secret_delete_confirm, label), !actions.busy) {
                actions.run { vault.deleteItem(item.id) }
            }
        }
    }
}

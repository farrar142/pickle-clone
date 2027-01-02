package app.pickleclone.ui

import app.pickleclone.ui.call.PhoneVerifyHost
import app.pickleclone.ui.peer.LocalContacts
import app.pickleclone.ui.peer.PhonebookPage
import app.pickleclone.ui.peer.rememberPhonebook
import app.pickleclone.ui.resources.phonebook_allow
import app.pickleclone.ui.resources.phonebook_read
import app.pickleclone.ui.resources.phonebook_read_label
import app.pickleclone.ui.resources.phonebook_title
import app.pickleclone.vault.VaultStatus
import app.pickleclone.ui.resources.vault_taken_by
import app.pickleclone.ui.resources.vault_send
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.saveable.rememberSaveable
import app.pickleclone.ui.proactive.ConnectCatalogScreen
import app.pickleclone.ui.proactive.ConnectHub
import app.pickleclone.ui.proactive.ConnectionScreen
import app.pickleclone.ui.proactive.INTRO_PAGE
import app.pickleclone.ui.proactive.LINKED_PAGE
import app.pickleclone.ui.proactive.LinkedScreen
import app.pickleclone.ui.proactive.ServiceIntroScreen
import app.pickleclone.ui.proactive.connectedPage
import app.pickleclone.ui.proactive.currentPage
import app.pickleclone.ui.proactive.popPage
import app.pickleclone.ui.proactive.pushPage
import app.pickleclone.ui.proactive.rememberConnectHub
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.text.input.KeyboardType
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.Chevron
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.Text
import app.pickleclone.ui.proactive.CONNECT_PAGE
import app.pickleclone.ui.proactive.ConnectPage
import app.pickleclone.ui.proactive.ConnectList
import app.pickleclone.ui.proactive.PhoneCalendarSection
import app.pickleclone.ui.proactive.PhoneDataSection
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.FinanceSection
import app.pickleclone.ui.proactive.PartnerSection
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.vault_apps_empty
import app.pickleclone.ui.resources.vault_apps_logins
import app.pickleclone.ui.resources.vault_disconnect
import app.pickleclone.ui.resources.vault_disconnect_confirm
import app.pickleclone.ui.resources.vault_disconnect_message
import app.pickleclone.ui.resources.vault_load_failed
import app.pickleclone.ui.resources.vault_password
import app.pickleclone.ui.resources.vault_save_failed
import app.pickleclone.ui.resources.vault_totp
import app.pickleclone.ui.resources.vault_totp_keep
import app.pickleclone.ui.resources.vault_totp_label
import app.pickleclone.ui.resources.vault_update
import app.pickleclone.ui.resources.vault_username
import app.pickleclone.vault.KeyState
import app.pickleclone.vault.Vault
import app.pickleclone.vault.VaultError
import app.pickleclone.vault.VaultItemView
import app.pickleclone.vault.VaultResult
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/**
 * 「연결된 앱 및 서비스」: 저장한 로그인의 목록과 바꾸기·연결 끊기. [editing] 은 연 화면([pushPage] 로 쌓은 것)이다.
 * `features.connectCatalog` 가 참이면 [ConnectCatalogScreen] 이다(명세 25). [hub] 는 그 화면이 메모리에 둔 목록이다.
 */
@Composable
fun ConnectedApps(
    vault: Vault,
    editing: String?,
    onSignOut: () -> Unit = {},
    hub: ConnectHub = rememberConnectHub(vault),
    pickleName: String = appName(),
    onEdit: (String?) -> Unit,
) {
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
    hub.Watch()
    // 안쪽 화면에서 돌아오면 보던 검색어·거르기·스크롤이다.
    var query by rememberSaveable { mutableStateOf("") }
    var filter by rememberSaveable { mutableStateOf<String?>(null) }
    val listState = rememberLazyListState()
    val ready = LocalProactive.current.ready
    val page = currentPage(editing)
    val open = { next: String -> onEdit(pushPage(editing, next)) }
    val close = { onEdit(popPage(editing)) }
    if (ready.connections && page?.startsWith(CONNECT_PAGE) == true) return ConnectPage(vault, page) { close() }
    if (page == PHONE_CONTACTS_PAGE) return PhoneVerifyHost { LocalContacts.current?.phonebook?.let { PhonebookPage(it, rememberPhonebook(it)) } }
    if (page == ACCESS_LOG) return AccessLogScreen(vault)
    if (page == KEY_SEND) return KeySendScreen(vault, onClose = close, onSignOut = onSignOut)
    if (connectedPage(page)) {
        when {
            hub.catalogOn == null -> Box(Modifier.fillMaxSize()) { Progress(Modifier.align(Alignment.Center)) }
            page.orEmpty().startsWith(INTRO_PAGE) -> ServiceIntroScreen(hub, vault, page.orEmpty().removePrefix(INTRO_PAGE), open, close)
            page.orEmpty().startsWith(LINKED_PAGE) -> LinkedScreen(hub, page.orEmpty().removePrefix(LINKED_PAGE).ifEmpty { null }, open)
            else -> ConnectionScreen(hub, vault, page.orEmpty(), open, close)
        }
        return
    }
    // 두 화면이 같이 두는 구획. 줄의 키는 위의 줄 수가 바뀌어도 구획의 상태가 남게 한다.
    val sections: LazyListScope.() -> Unit = {
        item("finance") { FinanceSection(vault) }
        item("partner") { PartnerSection() }
        if (ready.connections) item("calendar") { PhoneCalendarSection() }
        item("phone-data") { PhoneDataSection() }
        item("phone-contacts") { PhoneContactsCard { open(PHONE_CONTACTS_PAGE) } }
    }
    val keys: LazyListScope.() -> Unit = {
        item("key-transfer") { KeyTransferRows(vault) { open(KEY_SEND) } }
        item("key-gate") { Box(Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)) { KeyGate(vault) {} } }
        item("admin") { AdminNote() }
    }
    Box(Modifier.fillMaxSize()) {
        when (val s = items) {
            null -> Progress(Modifier.align(Alignment.Center))
            is VaultResult.Failed -> LoadFailed(stringResource(vaultMessage(s.error, Res.string.vault_load_failed)), { items = null; attempt++ })
            is VaultResult.Ok -> {
                val item = s.value.firstOrNull { it.id == page }
                if (item != null) {
                    EditLogin(vault, item) { close() }
                } else when (hub.catalogOn) {
                    null -> Progress(Modifier.align(Alignment.Center))
                    true -> ConnectCatalogScreen(
                        hub,
                        vault,
                        pickleName,
                        query,
                        { query = it },
                        filter,
                        { filter = it },
                        listState,
                        onAccessLog = { open(ACCESS_LOG) },
                        onOpen = open,
                    ) {
                        sections()
                        keys()
                    }
                    // 빈 상태 글도 목록 안에 둔다: 목록에 덮인 요소는 화면 읽기의 트리에서 빠진다.
                    false -> LazyColumn(Modifier.fillMaxSize()) {
                        item { AccessBanner(vault) { onEdit(ACCESS_LOG) } }
                        item { ConnectList(vault, ready.connections, onOpen = onEdit) }
                        sections()
                        item { SectionTitle(stringResource(Res.string.vault_apps_logins)) }
                        if (s.value.isEmpty()) item {
                            Text(
                                stringResource(Res.string.vault_apps_empty),
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
                            )
                        }
                        items(s.value, key = { it.id }) { row ->
                            ListRow(row.site.orEmpty(), detail = row.username.orEmpty(), onClick = { onEdit(row.id) }, trailing = { Chevron() })
                        }
                        keys()
                    }
                }
            }
        }
    }
}

/** 휴대폰 연락처의 접근 허용 카드. 연결한 뒤에는 그 화면으로 가는 줄이다. 서버가 켜지 않았으면 그리지 않는다. */
@Composable
private fun PhoneContactsCard(onOpen: () -> Unit) {
    val ui = LocalContacts.current?.phonebook ?: return
    val book = rememberPhonebook(ui).value ?: return
    val connected = book.thisDevice != null
    Column(Modifier.fillMaxWidth().padding(vertical = PickleTheme.spacing.sm), Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        SectionTitle(stringResource(Res.string.phonebook_title))
        if (connected) {
            ListRow(stringResource(Res.string.phonebook_read_label), detail = stringResource(Res.string.phonebook_read), onClick = onOpen, trailing = { Chevron() })
        } else {
            val side = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)
            Text(stringResource(Res.string.phonebook_read), side, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            PickleButton(stringResource(Res.string.phonebook_allow), onOpen, side, ButtonKind.Outline)
        }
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
        Text(site, style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface)
        KeyGate(vault) {
            SecureField(username, { username = it }, stringResource(Res.string.vault_username), keyboardType = KeyboardType.Email, enabled = !busy)
            SecureField(password, { password = it }, stringResource(Res.string.vault_password), secret = true, enabled = !busy)
            SecureField(
                totp,
                { totp = it },
                stringResource(if (item.hasTotp) Res.string.vault_totp_label else Res.string.vault_totp),
                secret = true,
                enabled = !busy,
                placeholder = if (item.hasTotp) stringResource(Res.string.vault_totp_keep) else null,
            )
            error?.takeIf { it != VaultError.NoKey }?.let { ErrorBox(stringResource(vaultMessage(it, Res.string.vault_save_failed))) }
            PickleButton(
                stringResource(Res.string.vault_update),
                { run { vault.updateLogin(item, username, password, totp) } },
                Modifier.fillMaxWidth(),
                enabled = !busy && username.isNotBlank(),
            )
            PickleButton(stringResource(Res.string.vault_disconnect), { confirming = true }, Modifier.fillMaxWidth(), ButtonKind.TextDanger, enabled = !busy)
        }
    }
    if (confirming) {
        PickleConfirmDialog(
            title = stringResource(Res.string.vault_disconnect_confirm, site),
            confirm = stringResource(Res.string.vault_disconnect),
            onConfirm = { confirming = false; run { vault.deleteItem(item.id) } },
            onDismiss = { confirming = false },
            message = stringResource(Res.string.vault_disconnect_message, item.username.orEmpty()),
            dismiss = stringResource(Res.string.cancel),
            danger = true,
        )
    }
}

const val KEY_SEND = "send"

/** 「연결된 앱」에서 연 휴대폰 연락처 화면. */
const val PHONE_CONTACTS_PAGE = "phone-contacts"

/** 「다른 기기에 보내기」(이 기기에 지금 키가 있을 때)와 마지막으로 키를 가져간 기기(명세 13). */
@Composable
private fun KeyTransferRows(vault: Vault, onSend: () -> Unit) {
    val revision by vault.revision.collectAsState()
    var status by remember { mutableStateOf<VaultStatus?>(null) }
    LaunchedEffect(revision) { status = (vault.status() as? VaultResult.Ok)?.value }
    val current = status ?: return
    Column {
        if (current.key == KeyState.Ready) ListRow(stringResource(Res.string.vault_send), onClick = onSend, trailing = { Chevron() })
        current.overview.key?.takenBy?.let {
            Text(
                stringResource(Res.string.vault_taken_by, it.model, localTime(it.at)),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
            )
        }
    }
}

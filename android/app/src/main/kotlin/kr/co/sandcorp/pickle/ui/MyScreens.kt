package kr.co.sandcorp.pickle.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.semantics
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.BuildConfig
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.ButtonKind
import kr.co.sandcorp.pickle.designsystem.Chevron
import kr.co.sandcorp.pickle.designsystem.ErrorBox
import kr.co.sandcorp.pickle.designsystem.ListRow
import kr.co.sandcorp.pickle.designsystem.LoadFailed
import kr.co.sandcorp.pickle.designsystem.PickleButton
import kr.co.sandcorp.pickle.designsystem.PickleConfirmDialog
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Progress
import kr.co.sandcorp.pickle.designsystem.ScreenHeader
import kr.co.sandcorp.pickle.designsystem.SectionTitle
import kr.co.sandcorp.pickle.designsystem.SwitchRow
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.LoggedInDevice
import kr.co.sandcorp.pickle.ui.peer.BlockedPage
import kr.co.sandcorp.pickle.ui.peer.FactsPage
import kr.co.sandcorp.pickle.ui.peer.LocalContacts
import kr.co.sandcorp.pickle.ui.peer.NeverPage
import kr.co.sandcorp.pickle.ui.proactive.CONNECT_PAGE
import kr.co.sandcorp.pickle.ui.proactive.KnownByPickle
import kr.co.sandcorp.pickle.ui.proactive.connectPageTitle
import kr.co.sandcorp.pickle.vault.Vault

/** 나의 피클에서 들어가는 화면. */
private enum class MyPage(val title: Int, val parent: MyPage? = null) {
    Privacy(R.string.my_privacy),
    Permission(R.string.my_permission),
    Account(R.string.my_account),
    Notifications(R.string.my_notifications),
    Devices(R.string.my_devices, Account),
    Terms(R.string.my_terms, Privacy),
    PrivacyPolicy(R.string.privacy_title, Privacy),
    ConnectedApps(R.string.vault_apps_title),
    Payments(R.string.my_payment),
    Secrets(R.string.my_secrets),
    Never(R.string.my_never),
    Facts(R.string.my_facts),
    Blocked(R.string.my_blocked),
    Pcs(R.string.my_pcs),
}

/** 금고가 있어야 열리는 화면. */
private val VAULT_PAGES = setOf(MyPage.ConnectedApps, MyPage.Payments, MyPage.Secrets)

/** 서버에 주소가 있어야 열리는 화면. */
private val PEER_PAGES = setOf(MyPage.Never, MyPage.Facts, MyPage.Blocked)

/** 서버가 아직 주지 않으면 줄 자체를 숨기는 것(기능이 없던 때의 목록에 없던 줄). */
private val HIDDEN_UNTIL_READY = setOf(MyPage.Never, MyPage.Facts, MyPage.Pcs)

/** 알림 설정 화면이 쓰는 서버 읽기·쓰기. `load` 는 못 받으면 null, `save` 는 저장됐으면 true. */
class NotificationSetting(
    val load: suspend () -> Boolean? = { true },
    val save: suspend (Boolean) -> Boolean = { true },
    /** 「피클 대화」. null 이면 그 줄을 두지 않는다. */
    val loadPeer: suspend () -> Boolean? = { null },
    val savePeer: suspend (Boolean) -> Boolean = { true },
)

/** 구역과 줄 순서는 명세 02 「나의 피클 탭」. */
private val MY_SECTIONS: List<Pair<Int, List<Pair<Int, MyPage>>>> = listOf(
    R.string.my_section_connect to listOf(
        R.string.my_connected_apps to MyPage.ConnectedApps,
        R.string.my_payment to MyPage.Payments,
        R.string.my_secrets to MyPage.Secrets,
        R.string.my_pcs to MyPage.Pcs,
    ),
    R.string.my_section_guard to listOf(
        R.string.my_permission to MyPage.Permission,
        R.string.my_facts to MyPage.Facts,
        R.string.my_never to MyPage.Never,
        R.string.my_blocked to MyPage.Blocked,
    ),
    R.string.my_section_account to listOf(
        R.string.my_account to MyPage.Account,
        R.string.my_notifications to MyPage.Notifications,
        R.string.my_privacy to MyPage.Privacy,
    ),
)

/** 아직 기능이 없는 것. 줄로 두지 않고 한 문단으로 적는다. */
private val MY_UPCOMING = listOf(
    R.string.my_usage_limit,
    R.string.my_limit_reset,
    R.string.my_visibility,
    R.string.my_display,
    R.string.my_widget,
    R.string.my_language,
    R.string.my_support,
)

const val MY_CHEVRON_TAG = "my-chevron"

@Composable
fun MyTab(
    onSignOut: () -> Unit,
    loadDevices: suspend () -> List<LoggedInDevice>?,
    notifications: NotificationSetting,
    pickleName: String,
    permission: PermissionUi,
    onTalk: () -> Unit,
    vault: Vault? = null,
) {
    var page by rememberSaveable { mutableStateOf<MyPage?>(null) }
    var editing by rememberSaveable { mutableStateOf<String?>(null) }
    val contacts = LocalContacts.current
    var peerPages by remember { mutableStateOf(emptySet<MyPage>()) }
    val pcs = LocalPcs.current
    var pcsServed by remember { mutableStateOf(false) }
    /** 「허락」 화면을 연 PC. 뒤로 가면 그 PC 로 돌아간다. */
    var levelFrom by rememberSaveable { mutableStateOf<String?>(null) }
    val back = {
        if (page == MyPage.Permission && levelFrom != null) {
            page = MyPage.Pcs
            editing = levelFrom
            levelFrom = null
        } else if (editing != null) {
            editing = null
        } else {
            page = page?.parent
        }
    }
    BackHandler(enabled = page != null) { back() }
    when (val p = page) {
        null -> {
            val vaultOn = vault != null && vault.available.collectAsState().value
            if (vault != null) LaunchedEffect(vault) { vault.refreshAvailable() }
            if (contacts != null) {
                LaunchedEffect(contacts) {
                    val service = contacts.service
                    peerPages = buildSet {
                        if (service.neverItems() is ApiResult.Ok) add(MyPage.Never)
                        if (service.facts() is ApiResult.Ok) add(MyPage.Facts)
                        if (service.blocks() is ApiResult.Ok) add(MyPage.Blocked)
                    }
                }
            }
            if (pcs != null) {
                LaunchedEffect(pcs) {
                    // 기능이 꺼진 사용자에게는 404 라 줄이 없다. 못 닿았으면 알던 대로 둔다.
                    when (pcs.links.list()) {
                        is ApiResult.Ok -> pcsServed = true
                        is ApiResult.Failure -> pcsServed = false
                        is ApiResult.NetworkError -> Unit
                    }
                }
            }
            MyList(vaultOn, if (pcsServed) peerPages + MyPage.Pcs else peerPages) { page = it }
        }
        else -> SubPage(
            when {
                p == MyPage.Pcs && editing == PC_NEW -> stringResource(R.string.pc_add)
                p == MyPage.Pcs && editing != null -> stringResource(R.string.pc_settings)
                p in VAULT_PAGES && editing == ACCESS_LOG -> stringResource(R.string.vault_log_title)
                p == MyPage.Payments && editing == NEW_ITEM -> stringResource(R.string.vault_card_add)
                p == MyPage.Secrets && editing == NEW_ITEM -> stringResource(R.string.vault_secret_add)
                p == MyPage.ConnectedApps && editing?.startsWith(CONNECT_PAGE) == true -> connectPageTitle(editing.orEmpty())
                p == MyPage.ConnectedApps -> stringResource(p.title, pickleName)
                else -> stringResource(p.title)
            },
            onBack = { back() }) {
            when (p) {
                MyPage.Account -> MyRow(stringResource(R.string.my_devices)) { page = MyPage.Devices }
                MyPage.Devices -> DeviceList(loadDevices, onSignOut)
                MyPage.Privacy -> {
                    MyRow(stringResource(R.string.my_terms)) { page = MyPage.Terms }
                    MyRow(stringResource(R.string.privacy_title)) { page = MyPage.PrivacyPolicy }
                }
                MyPage.Terms -> Document(R.string.terms_body)
                MyPage.PrivacyPolicy -> Document(R.string.privacy_body)
                MyPage.Notifications -> NotificationPage(notifications)
                MyPage.Permission -> PermissionScreen(pickleName, permission, onTalk)
                MyPage.ConnectedApps -> if (vault != null) ConnectedApps(vault, editing) { editing = it }
                MyPage.Payments -> if (vault != null) DeviceLocked(stringResource(p.title), onDenied = { back() }) { PaymentMethods(vault, editing) { editing = it } }
                MyPage.Never -> if (contacts != null) NeverPage(contacts)
                MyPage.Facts -> if (contacts != null) KnownByPickle({ (contacts.service.facts() as? ApiResult.Ok)?.value?.isEmpty() == true }) { FactsPage(contacts) }
                MyPage.Blocked -> if (contacts != null) BlockedPage(contacts)
                MyPage.Pcs -> if (pcs != null) PcPages(pcs, editing, { editing = it }) {
                    levelFrom = editing
                    editing = null
                    page = MyPage.Permission
                }
                MyPage.Secrets -> if (vault != null) DeviceLocked(stringResource(p.title), onDenied = { back() }) { SecretItems(vault, editing) { editing = it } }
                else -> Unit
            }
        }
    }
}

@Composable
private fun MyList(hasVault: Boolean, peerPages: Set<MyPage>, onOpen: (MyPage) -> Unit) {
    Column(Modifier.fillMaxSize()) {
        TabTitle(R.string.tab_my)
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())) {
            for ((section, rows) in MY_SECTIONS) {
                SectionTitle(stringResource(section))
                for ((label, row) in rows) {
                    if (row in HIDDEN_UNTIL_READY && row !in peerPages) continue
                    val open = (hasVault || row !in VAULT_PAGES) && (row !in PEER_PAGES || row in peerPages)
                    MyRow(stringResource(label), if (open) ({ onOpen(row) }) else null)
                }
            }
            SectionTitle(stringResource(R.string.my_section_upcoming))
            val upcoming = MY_UPCOMING.map { stringResource(it) }.joinToString(" · ")
            Text(
                upcoming,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
            )
            Text(
                BuildConfig.VERSION_NAME,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.align(Alignment.CenterHorizontally).padding(PickleTheme.spacing.lg),
            )
        }
    }
}

/** 다음 화면으로 가는 줄. `onClick` 이 없으면(지금은 못 여는 것) 흐리고 화살표가 없다. */
@Composable
private fun MyRow(label: String, onClick: (() -> Unit)?) {
    ListRow(
        label,
        modifier = if (onClick == null) Modifier.semantics(mergeDescendants = true) { disabled() } else Modifier,
        onClick = onClick,
        enabled = onClick != null,
        trailing = onClick?.let { { Box(Modifier.testTag(MY_CHEVRON_TAG)) { Chevron() } } },
    )
}

/** 앱에 넣어 둔 문서. 서버를 부르지 않아 오프라인에서도 열린다. */
@Composable
private fun Document(body: Int) {
    Text(
        stringResource(body),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(PickleTheme.spacing.screenHorizontal),
    )
}

private sealed interface DevicesState {
    data object Loading : DevicesState
    data object Failed : DevicesState
    data class Loaded(val items: List<LoggedInDevice>) : DevicesState
}

/** 로그인된 기기(읽기만)와 그 아래 「이 기기에서 로그아웃」. */
@Composable
private fun DeviceList(loadDevices: suspend () -> List<LoggedInDevice>?, onSignOut: () -> Unit) {
    var attempt by remember { mutableIntStateOf(0) }
    var state by remember { mutableStateOf<DevicesState>(DevicesState.Loading) }
    var confirming by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(attempt) {
        state = DevicesState.Loading
        state = loadDevices()?.let { DevicesState.Loaded(it) } ?: DevicesState.Failed
    }
    val current = (state as? DevicesState.Loaded)?.items?.firstOrNull { it.current }?.model
    // 되돌릴 수 없는 동작이라 다른 줄과 떨어뜨린다. 목록을 못 받아도 로그아웃은 할 수 있다.
    val signOut: @Composable () -> Unit = {
        PickleButton(
            if (current != null) stringResource(R.string.devices_sign_out_named, current) else stringResource(R.string.devices_sign_out),
            { confirming = true },
            Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.lg),
            kind = ButtonKind.TextDanger,
        )
    }
    when (val s = state) {
        is DevicesState.Loaded -> LazyColumn(Modifier.fillMaxSize()) {
            items(s.items, key = { it.id }) { DeviceRow(it) }
            item { signOut() }
        }
        else -> Column(Modifier.fillMaxSize()) {
            Box(Modifier.weight(1f).fillMaxWidth()) {
                if (s == DevicesState.Failed) {
                    LoadFailed(stringResource(R.string.devices_error), { attempt++ })
                } else {
                    Progress(Modifier.align(Alignment.Center))
                }
            }
            signOut()
        }
    }
    if (confirming) {
        PickleConfirmDialog(
            title = stringResource(R.string.devices_sign_out_confirm),
            message = stringResource(R.string.devices_sign_out_message),
            confirm = stringResource(R.string.sign_out),
            onConfirm = { confirming = false; onSignOut() },
            onDismiss = { confirming = false },
            dismiss = stringResource(R.string.cancel),
            danger = true,
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DeviceRow(d: LoggedInDevice) {
    Column(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)) {
        Column(Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.row).padding(vertical = PickleTheme.spacing.sm)) {
            // 큰 글씨·좁은 화면에서 「이 기기」는 눌려 깨지지 않고 다음 줄로 간다.
            FlowRow(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm), itemVerticalAlignment = Alignment.CenterVertically) {
                Text(d.model ?: stringResource(R.string.devices_unknown), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
                if (d.current) Text(stringResource(R.string.devices_current), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            }
            val details = listOfNotNull(
                d.appVersion?.let { stringResource(R.string.devices_app_version, it) },
                if (d.current) stringResource(R.string.devices_in_use)
                else d.lastSeenAt?.let(::createdLabel)?.let { stringResource(R.string.devices_last_seen, it) },
            )
            if (details.isNotEmpty()) {
                Text(details.joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    }
}

private sealed interface SettingState {
    data object Loading : SettingState
    data object Failed : SettingState
    data class Loaded(val on: Boolean, val peer: Boolean?) : SettingState
}

/** 「작업 끝」·「피클 대화」 켜기·끄기. */
@Composable
private fun NotificationPage(setting: NotificationSetting) {
    var attempt by remember { mutableIntStateOf(0) }
    var state by remember { mutableStateOf<SettingState>(SettingState.Loading) }
    LaunchedEffect(attempt) {
        state = SettingState.Loading
        state = setting.load()?.let { SettingState.Loaded(it, setting.loadPeer()) } ?: SettingState.Failed
    }
    Box(Modifier.fillMaxSize()) {
        when (val s = state) {
            SettingState.Loading -> Progress(Modifier.align(Alignment.Center))
            SettingState.Failed -> LoadFailed(stringResource(R.string.notifications_error), { attempt++ })
            is SettingState.Loaded -> Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState())) {
                NotificationSwitch(R.string.notifications_task_done, s.on, setting.save)
                s.peer?.let { NotificationSwitch(R.string.notifications_peer, it, setting.savePeer) }
            }
        }
    }
}

/** 누르면 바로 저장하고, 실패하면 이전 값으로 돌린다. */
@Composable
private fun NotificationSwitch(label: Int, initial: Boolean, save: suspend (Boolean) -> Boolean) {
    var on by remember { mutableStateOf(initial) }
    var saving by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    SwitchRow(
        stringResource(label),
        checked = on,
        onCheckedChange = { next ->
            val before = on
            on = next
            saving = true
            failed = false
            scope.launch {
                if (!save(next)) {
                    on = before
                    failed = true
                }
                saving = false
            }
        },
        enabled = !saving,
    )
    if (failed) ErrorBox(stringResource(R.string.notifications_save_error), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md))
}

/** 뒤로 가기와 제목이 있는 하위 화면. */
@Composable
internal fun SubPage(title: String, onBack: () -> Unit, content: @Composable () -> Unit) {
    Column(Modifier.fillMaxSize()) {
        ScreenHeader(title, onBack = onBack)
        content()
    }
}

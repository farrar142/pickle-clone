package kr.co.sandcorp.pickle.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.semantics
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.BuildConfig
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleIcons
import kr.co.sandcorp.pickle.designsystem.PickleTheme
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
}

/** 금고가 있어야 열리는 화면. */
private val VAULT_PAGES = setOf(MyPage.ConnectedApps, MyPage.Payments, MyPage.Secrets)

/** 서버에 주소가 있어야 열리는 화면. */
private val PEER_PAGES = setOf(MyPage.Never, MyPage.Facts, MyPage.Blocked)

/** 서버가 아직 주지 않으면 줄 자체를 숨기는 것(기능이 없던 때의 목록에 없던 줄). */
private val HIDDEN_UNTIL_READY = setOf(MyPage.Never, MyPage.Facts)

/** 알림 설정 화면이 쓰는 서버 읽기·쓰기. `load` 는 못 받으면 null, `save` 는 저장됐으면 true. */
class NotificationSetting(
    val load: suspend () -> Boolean? = { true },
    val save: suspend (Boolean) -> Boolean = { true },
    /** 「피클 대화」. null 이면 그 줄을 두지 않는다. */
    val loadPeer: suspend () -> Boolean? = { null },
    val savePeer: suspend (Boolean) -> Boolean = { true },
)

/** 줄 순서는 명세 §2. `page` 가 없는 줄은 아직 기능이 없다. */
private val MY_ROWS: List<Pair<Int, MyPage?>> = listOf(
    R.string.my_usage_limit to null,
    R.string.my_limit_reset to null,
    R.string.my_connected_apps to MyPage.ConnectedApps,
    R.string.my_privacy to MyPage.Privacy,
    R.string.my_payment to MyPage.Payments,
    R.string.my_secrets to MyPage.Secrets,
    R.string.my_visibility to null,
    R.string.my_permission to MyPage.Permission,
    R.string.my_account to MyPage.Account,
    R.string.my_never to MyPage.Never,
    R.string.my_facts to MyPage.Facts,
    R.string.my_blocked to MyPage.Blocked,
    R.string.my_notifications to MyPage.Notifications,
    R.string.my_display to null,
    R.string.my_widget to null,
    R.string.my_language to null,
    R.string.my_support to null,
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
    val back = { if (editing != null) editing = null else page = page?.parent }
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
            MyList(vaultOn, peerPages) { page = it }
        }
        else -> SubPage(
            when {
                p in VAULT_PAGES && editing == ACCESS_LOG -> stringResource(R.string.vault_log_title)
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
            for ((label, row) in MY_ROWS) {
                if (row in HIDDEN_UNTIL_READY && row !in peerPages) continue
                val page = row?.takeIf { (hasVault || it !in VAULT_PAGES) && (it !in PEER_PAGES || it in peerPages) }
                MyRow(stringResource(label), page?.let { { onOpen(it) } })
            }
            Text(
                BuildConfig.VERSION_NAME,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.align(Alignment.CenterHorizontally).padding(PickleTheme.spacing.lg),
            )
        }
    }
}

/** 설정 줄 하나. `onClick` 이 없으면 흐리고 눌림(물결)·화살표가 없다. */
@Composable
private fun MyRow(label: String, onClick: (() -> Unit)?) {
    val base = Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget)
    val state = if (onClick != null) {
        base.clickable(role = Role.Button, onClick = onClick)
    } else {
        base.alpha(PickleTheme.alpha.disabled).semantics(mergeDescendants = true) { disabled() }
    }
    Row(
        state.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
        if (onClick != null) {
            Icon(
                painterResource(PickleIcons.ChevronRight),
                contentDescription = null,
                modifier = Modifier.size(PickleTheme.sizes.iconMd).testTag(MY_CHEVRON_TAG),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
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

/** 로그인된 기기(읽기만)와 맨 아래 「이 기기 로그아웃」. */
@Composable
private fun DeviceList(loadDevices: suspend () -> List<LoggedInDevice>?, onSignOut: () -> Unit) {
    var attempt by remember { mutableIntStateOf(0) }
    var state by remember { mutableStateOf<DevicesState>(DevicesState.Loading) }
    var confirming by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(attempt) {
        state = DevicesState.Loading
        state = loadDevices()?.let { DevicesState.Loaded(it) } ?: DevicesState.Failed
    }
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when (val s = state) {
                DevicesState.Loading -> CircularProgressIndicator(Modifier.align(Alignment.Center))
                DevicesState.Failed -> Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(stringResource(R.string.devices_error), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    TextButton(onClick = { attempt++ }) { Text(stringResource(R.string.connect_retry)) }
                }
                is DevicesState.Loaded -> LazyColumn(Modifier.fillMaxSize()) { items(s.items, key = { it.id }) { DeviceRow(it) } }
            }
        }
        TextButton(onClick = { confirming = true }, modifier = Modifier.fillMaxWidth().padding(PickleTheme.spacing.sm)) {
            Text(stringResource(R.string.devices_sign_out), color = MaterialTheme.colorScheme.error)
        }
    }
    if (confirming) {
        AlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text(stringResource(R.string.devices_sign_out_confirm)) },
            confirmButton = { TextButton(onClick = { confirming = false; onSignOut() }) { Text(stringResource(R.string.sign_out)) } },
            dismissButton = { TextButton(onClick = { confirming = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}

@Composable
private fun DeviceRow(d: LoggedInDevice) {
    Column(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md)) {
        Row(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm), verticalAlignment = Alignment.CenterVertically) {
            Text(d.model ?: stringResource(R.string.devices_unknown), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurface)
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
            SettingState.Loading -> CircularProgressIndicator(Modifier.align(Alignment.Center))
            SettingState.Failed -> Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(stringResource(R.string.notifications_error), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                TextButton(onClick = { attempt++ }) { Text(stringResource(R.string.connect_retry)) }
            }
            is SettingState.Loaded -> Column(Modifier.fillMaxWidth()) {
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
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = PickleTheme.sizes.touchTarget)
            .toggleable(value = on, enabled = !saving, role = Role.Switch) { next ->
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
            }
            .padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(stringResource(label), modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
        Switch(checked = on, onCheckedChange = null, enabled = !saving)
    }
    if (failed) {
        Text(
            stringResource(R.string.notifications_save_error),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.error,
            modifier = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal),
        )
    }
}

/** 뒤로 가기와 제목이 있는 하위 화면. */
@Composable
internal fun SubPage(title: String, onBack: () -> Unit, content: @Composable () -> Unit) {
    val back = stringResource(R.string.back)
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier.size(PickleTheme.sizes.touchTarget).clickable(role = Role.Button, onClick = onBack).semantics { contentDescription = back },
                contentAlignment = Alignment.Center,
            ) {
                Icon(painterResource(PickleIcons.ArrowBack), contentDescription = null, modifier = Modifier.size(PickleTheme.sizes.icon), tint = MaterialTheme.colorScheme.onSurface)
            }
            Text(title, style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.padding(vertical = PickleTheme.spacing.md))
        }
        content()
    }
}

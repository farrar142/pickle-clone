package app.pickleclone.ui

import app.pickleclone.protocol.SignOutReason
import androidx.compose.runtime.staticCompositionLocalOf
import app.pickleclone.ui.resources.devices_sign_out_others
import app.pickleclone.ui.resources.devices_sign_out_others_confirm
import app.pickleclone.ui.resources.devices_sign_out_other_confirm
import app.pickleclone.ui.resources.devices_sign_out_failed
import app.pickleclone.ui.resources.signed_out_remote
import app.pickleclone.ui.resources.signed_out_limit
import app.pickleclone.ui.resources.signed_out_protection
import app.pickleclone.ui.resources.signed_out_protection_hint
import androidx.compose.foundation.ScrollState
import app.pickleclone.ui.basics.HistoryPage
import app.pickleclone.ui.basics.rememberHistoryServed
import app.pickleclone.ui.basics.SharingScreen
import app.pickleclone.ui.basics.ReportScreen
import androidx.compose.ui.platform.LocalUriHandler
import app.pickleclone.ui.basics.AccountDeletionScreen
import app.pickleclone.ui.basics.AccountEditor
import app.pickleclone.ui.basics.AccountRows
import app.pickleclone.ui.basics.accountFieldTitle
import app.pickleclone.ui.resources.history_title
import app.pickleclone.ui.resources.security_title
import app.pickleclone.ui.resources.report_title
import app.pickleclone.ui.resources.my_feedback
import app.pickleclone.ui.call.PhoneRecordsPage
import app.pickleclone.ui.call.rememberPhoneList
import app.pickleclone.ui.resources.phone_records_title
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import org.jetbrains.compose.resources.stringResource
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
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
import app.pickleclone.designsystem.SwitchRow
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.QuietHours
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.LoggedInDevice
import app.pickleclone.ui.peer.PhonebookPage
import app.pickleclone.ui.peer.rememberPhonebook
import app.pickleclone.ui.peer.BlockedPage
import app.pickleclone.ui.peer.FactsPage
import app.pickleclone.ui.peer.LocalContacts
import app.pickleclone.ui.peer.NeverPage
import app.pickleclone.ui.proactive.CONNECT_PAGE
import app.pickleclone.ui.proactive.KnownByPickle
import app.pickleclone.ui.proactive.connectPageTitle
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.account_login
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.devices_app_version
import app.pickleclone.ui.resources.devices_current
import app.pickleclone.ui.resources.devices_error
import app.pickleclone.ui.resources.devices_in_use
import app.pickleclone.ui.resources.devices_last_seen
import app.pickleclone.ui.resources.deletion_row
import app.pickleclone.ui.resources.deletion_title
import app.pickleclone.ui.resources.devices_sign_out
import app.pickleclone.ui.resources.devices_sign_out_confirm
import app.pickleclone.ui.resources.devices_sign_out_message
import app.pickleclone.ui.resources.devices_sign_out_named
import app.pickleclone.ui.resources.devices_unknown
import app.pickleclone.ui.resources.phonebook_title
import app.pickleclone.ui.resources.my_account
import app.pickleclone.ui.resources.my_blocked
import app.pickleclone.ui.resources.my_connected_apps
import app.pickleclone.ui.resources.my_devices
import app.pickleclone.ui.resources.account_profile_title
import app.pickleclone.ui.resources.my_display
import app.pickleclone.ui.resources.my_language
import app.pickleclone.ui.resources.my_section_app
import app.pickleclone.ui.resources.my_facts
import app.pickleclone.ui.resources.my_language
import app.pickleclone.ui.resources.my_never
import app.pickleclone.ui.resources.my_notifications
import app.pickleclone.ui.resources.my_payment
import app.pickleclone.ui.resources.my_pcs
import app.pickleclone.ui.resources.my_permission
import app.pickleclone.ui.resources.my_privacy
import app.pickleclone.ui.resources.my_personal_info
import app.pickleclone.ui.resources.my_secrets
import app.pickleclone.ui.resources.vault_info_add
import app.pickleclone.ui.resources.my_section_account
import app.pickleclone.ui.resources.my_section_connect
import app.pickleclone.ui.resources.my_section_guard
import app.pickleclone.ui.resources.my_app_version
import app.pickleclone.ui.resources.my_support
import app.pickleclone.ui.resources.my_terms
import app.pickleclone.ui.resources.my_visibility
import app.pickleclone.ui.resources.widget_title
import app.pickleclone.ui.widget.LocalWidgetPin
import app.pickleclone.ui.widget.WidgetScreen
import app.pickleclone.ui.resources.phone_delete
import app.pickleclone.ui.resources.phone_my_number
import app.pickleclone.ui.resources.phone_my_number_failed
import app.pickleclone.ui.call.MyNumberInput
import app.pickleclone.ui.call.PhoneIdentityPage
import app.pickleclone.ui.call.rememberPhoneIdentity
import app.pickleclone.ui.resources.phone_identity_title
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.MyPhoneNumber
import app.pickleclone.protocol.myPhoneNumber
import app.pickleclone.protocol.deleteMyPhoneNumber
import app.pickleclone.ui.resources.notifications_device_off
import app.pickleclone.ui.resources.phonebook_open_settings
import app.pickleclone.ui.resources.notifications_device_blocked
import app.pickleclone.ui.resources.notifications_error
import app.pickleclone.ui.resources.notifications_hide_content
import app.pickleclone.ui.resources.notifications_friend_accept
import app.pickleclone.ui.resources.notifications_marketing
import app.pickleclone.ui.resources.notifications_friend_request
import app.pickleclone.ui.resources.notifications_peer
import app.pickleclone.ui.resources.notifications_progress
import app.pickleclone.ui.resources.notifications_save_error
import app.pickleclone.ui.resources.notifications_task_done
import app.pickleclone.ui.resources.pc_add
import app.pickleclone.ui.resources.pc_level_title
import app.pickleclone.ui.resources.pc_settings
import app.pickleclone.ui.resources.privacy_body
import app.pickleclone.ui.resources.safety_title
import app.pickleclone.ui.resources.safety_body
import app.pickleclone.ui.resources.data_title
import app.pickleclone.ui.resources.privacy_title
import app.pickleclone.ui.resources.vault_proof_body
import app.pickleclone.ui.resources.vault_proof_sources
import app.pickleclone.ui.resources.vault_proof_title
import app.pickleclone.ui.resources.sign_out
import app.pickleclone.ui.resources.tab_my
import app.pickleclone.ui.resources.terms_body
import app.pickleclone.ui.resources.vault_apps_title
import app.pickleclone.ui.resources.vault_card_add
import app.pickleclone.ui.resources.vault_log_title
import app.pickleclone.ui.resources.vault_secret_add
import app.pickleclone.ui.resources.vault_send
import app.pickleclone.vault.Vault
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.foundation.layout.size
import app.pickleclone.designsystem.PickleIcons
import org.jetbrains.compose.resources.painterResource
import app.pickleclone.ui.resources.close
import app.pickleclone.ui.proactive.connectedPage
import app.pickleclone.ui.proactive.connectedTitle
import app.pickleclone.ui.proactive.LINKED_PAGE
import app.pickleclone.ui.proactive.MyConnectedApps
import app.pickleclone.ui.proactive.currentPage
import app.pickleclone.ui.proactive.popPage
import app.pickleclone.ui.proactive.rememberConnectHub

/** 나의 피클에서 들어가는 화면. */
private enum class MyPage(val title: StringResource, val parent: MyPage? = null) {
    Privacy(Res.string.data_title),
    Permission(Res.string.my_permission),
    Account(Res.string.my_account),
    Notifications(Res.string.my_notifications),
    Display(Res.string.my_display),
    Language(Res.string.my_language),
    Security(Res.string.security_title),
    Devices(Res.string.my_devices, Account),
    Profile(Res.string.account_profile_title, Account),
    DeleteAccount(Res.string.deletion_title, Account),
    Phonebook(Res.string.phonebook_title),
    Login(Res.string.account_login, Account),
    Terms(Res.string.my_terms, Privacy),
    PrivacyPolicy(Res.string.privacy_title, Privacy),
    Safety(Res.string.safety_title, Privacy),
    VaultProof(Res.string.vault_proof_title, Privacy),
    ConnectedApps(Res.string.vault_apps_title),
    Payments(Res.string.my_payment),
    Secrets(Res.string.my_secrets),
    PersonalInfo(Res.string.my_personal_info),
    Never(Res.string.my_never),
    Facts(Res.string.my_facts),
    Blocked(Res.string.my_blocked),
    Pcs(Res.string.my_pcs),
    MyNumber(Res.string.phone_my_number),
    Phone(Res.string.phone_identity_title, Account),
    PhoneRecords(Res.string.phone_records_title),
    History(Res.string.history_title),
    Widget(Res.string.widget_title),
    // 아직 만들지 않은 화면. [HIDDEN_UNTIL_READY] 에 두어 줄이 없다.
    Sharing(Res.string.my_visibility),
    Report(Res.string.report_title),
}

internal val MY_HISTORY_PAGE = MyPage.History.name
internal val MY_ACCOUNT_PAGE = MyPage.Account.name
internal val MY_NOTIFICATIONS_PAGE = MyPage.Notifications.name
internal val MY_DISPLAY_PAGE = MyPage.Display.name
internal val MY_SECURITY_PAGE = MyPage.Security.name
internal val MY_REPORT_PAGE = MyPage.Report.name
internal val MY_SHARING_PAGE = MyPage.Sharing.name
internal val MY_PHONE_PAGE = MyPage.Phone.name
internal val MY_PHONEBOOK_PAGE = MyPage.Phonebook.name
internal val MY_DELETE_PAGE = MyPage.DeleteAccount.name
internal val MY_LOGIN_PAGE = MyPage.Login.name
internal val MY_CONNECTIONS_PAGE = MyPage.ConnectedApps.name

internal fun feedbackUri(email: String, subject: String? = null, body: String? = null): String {
    val query = listOfNotNull(subject?.let { "subject=" + percentEncode(it) }, body?.let { "body=" + percentEncode(it) })
    return "mailto:$email" + if (query.isEmpty()) "" else query.joinToString("&", "?")
}

private fun percentEncode(value: String): String = value.encodeToByteArray().joinToString("") { byte ->
    val c = byte.toInt().toChar()
    if (c in 'a'..'z' || c in 'A'..'Z' || c in '0'..'9' || c in "-_.~") "$c" else "%" + byte.toUByte().toString(16).uppercase().padStart(2, '0')
}

/** 금고가 있어야 열리는 화면. */
private val VAULT_PAGES = setOf(MyPage.ConnectedApps, MyPage.Payments, MyPage.Secrets, MyPage.PersonalInfo)

/** 서버에 주소가 있어야 열리는 화면. */
private val PEER_PAGES = setOf(MyPage.Never, MyPage.Facts, MyPage.Blocked)

/** 서버가 아직 주지 않으면 줄 자체를 숨기는 것(기능이 없던 때의 목록에 없던 줄). */
private val HIDDEN_UNTIL_READY = setOf(MyPage.Never, MyPage.Facts, MyPage.Pcs, MyPage.MyNumber, MyPage.PhoneRecords, MyPage.History, MyPage.Sharing, MyPage.Report, MyPage.Phonebook, MyPage.Security)

/** 그 기능이 [LocalNotYet] 에 있으면 줄째 감춘다. 알림은 원격 푸시가 없어 받지 못한다. */
private fun needs(page: MyPage): NotYet? = when (page) {
    in VAULT_PAGES -> NotYet.Vault
    MyPage.Notifications -> NotYet.Notifications
    MyPage.Blocked, MyPage.Sharing -> NotYet.Contacts
    else -> null
}

/** 알림 설정 화면이 쓰는 서버 읽기·쓰기. `load` 는 못 받으면 null, `save` 는 저장됐으면 true. */
class NotificationSetting(
    val load: suspend () -> Boolean? = { true },
    val save: suspend (Boolean) -> Boolean = { true },
    /** 「피클 대화」. null 이면 그 줄을 두지 않는다. */
    val loadPeer: suspend () -> Boolean? = { null },
    val savePeer: suspend (Boolean) -> Boolean = { true },
    /** 「모든 알림」. null 이면 그 줄을 두지 않는다. */
    val loadAll: suspend () -> Boolean? = { null },
    val saveAll: suspend (Boolean) -> Boolean = { true },
    /** 「작업 진행」. null 이면 그 줄을 두지 않는다. */
    val loadProgress: suspend () -> Boolean? = { null },
    val saveProgress: suspend (Boolean) -> Boolean = { true },
    /** 「새 친구 요청」「친구 요청 수락됨」. null 이면 그 줄을 두지 않는다. */
    val loadFriendRequest: suspend () -> Boolean? = { null },
    val saveFriendRequest: suspend (Boolean) -> Boolean = { true },
    val loadFriendAccept: suspend () -> Boolean? = { null },
    val saveFriendAccept: suspend (Boolean) -> Boolean = { true },
    /** 대화 정보의 알림 스위치. null 이면 그 줄을 두지 않는다. */
    val loadChat: suspend () -> Boolean? = { null },
    val saveChat: suspend (Boolean) -> Boolean = { true },
    /** 「조용한 시간」. null 이면 그 줄을 두지 않는다. */
    val loadQuiet: suspend () -> QuietHours? = { null },
    val saveQuiet: suspend (QuietHours) -> Boolean = { true },
    /** 「광고성 정보 받기」. null 이면 그 줄을 두지 않는다. */
    val loadMarketing: suspend () -> Boolean? = { null },
    val saveMarketing: suspend (Boolean) -> Boolean = { true },
)

/** 구역과 줄 순서는 명세 02 「나의 피클 탭」. */
private val MY_SECTIONS: List<Pair<StringResource, List<Pair<StringResource, MyPage>>>> = listOf(
    Res.string.my_section_connect to listOf(
        Res.string.my_connected_apps to MyPage.ConnectedApps,
        Res.string.my_payment to MyPage.Payments,
        Res.string.my_secrets to MyPage.Secrets,
        Res.string.my_personal_info to MyPage.PersonalInfo,
        Res.string.my_pcs to MyPage.Pcs,
        Res.string.phonebook_title to MyPage.Phonebook,
        Res.string.history_title to MyPage.History,
    ),
    Res.string.my_section_guard to listOf(
        Res.string.my_permission to MyPage.Permission,
        Res.string.my_facts to MyPage.Facts,
        Res.string.my_never to MyPage.Never,
        Res.string.my_blocked to MyPage.Blocked,
        Res.string.my_visibility to MyPage.Sharing,
        Res.string.security_title to MyPage.Security,
    ),
    Res.string.my_section_account to listOf(
        Res.string.my_account to MyPage.Account,
        Res.string.phone_my_number to MyPage.MyNumber,
        Res.string.phone_records_title to MyPage.PhoneRecords,
        Res.string.widget_title to MyPage.Widget,
        Res.string.my_privacy to MyPage.Privacy,
    ),
    Res.string.my_section_app to listOf(
        Res.string.my_notifications to MyPage.Notifications,
        Res.string.my_display to MyPage.Display,
        Res.string.my_language to MyPage.Language,
    ),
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
    /** 처음에 열 화면의 이름. [onPage] 가 지금 보는 화면의 이름을 알린다. */
    startPage: String? = null,
    onPage: (String?) -> Unit = {},
    /** 화면 카드에서 왔으면 처음 연 화면의 뒤로 가기가 이것이다. */
    onExit: (() -> Unit)? = null,
) {
    var page by rememberSaveable { mutableStateOf(MyPage.entries.firstOrNull { it.name == startPage }) }
    val entry: String? = rememberSaveable { startPage.takeIf { onExit != null }.orEmpty() }
    LaunchedEffect(page) { onPage(page?.name) }
    var editing by rememberSaveable { mutableStateOf<String?>(null) }
    // 「연결됨」을 「나의 피클」에서 바로 열었으면 뒤로도 여기로 온다.
    var linkedFromMy by rememberSaveable { mutableStateOf(false) }
    // 안쪽 화면에서 돌아오면 보던 자리다.
    val listScroll = rememberScrollState()
    val contacts = LocalContacts.current
    var peerPages by remember { mutableStateOf(emptySet<MyPage>()) }
    val pcs = LocalPcs.current
    var pcsServed by remember { mutableStateOf(false) }
    val server = LocalProactive.current.server
    // 실제 전화를 켠 서버만 「내 전화번호」를 둔다.
    var numberServed by rememberSaveable { mutableStateOf(false) }
    val account = LocalAccountLogin.current
    // 번호 인증을 켠 서버(명세 17)는 「내 계정」에 「전화번호」를 두고 「내 전화번호」를 없앤다.
    val identity = rememberPhoneIdentity(server)
    // 번호 연락처를 켠 서버만 「주소록」을 둔다.
    var phonebookServed by rememberSaveable { mutableStateOf(false) }
    // 줄의 유무를 첫 화면 안에서 읽으면 돌아올 때 잠깐 줄어 보던 자리가 어긋난다.
    val phones = rememberPhoneList()
    val historyServed = rememberHistoryServed()
    // 닫기는 연결 화면을 열기 전 화면으로 간다.
    val closeConnect = {
        editing = null
        if (onExit != null && page?.name == entry) onExit() else page = page?.parent
    }
    val back = {
        val open = editing
        if (linkedFromMy && open == LINKED_PAGE) {
            closeConnect()
        } else if (page == MyPage.Pcs && open?.startsWith(PC_LEVEL) == true) {
            editing = open.removePrefix(PC_LEVEL)
        } else if (open != null) {
            // 연결 화면의 안쪽 화면은 하나씩 걷는다.
            editing = if (page == MyPage.ConnectedApps) popPage(open) else null
        } else if (onExit != null && page?.name == entry) {
            onExit()
        } else {
            page = page?.parent
        }
    }
    val hub = vault?.let { rememberConnectHub(it) }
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
                        if (service.sharingDefaults() is ApiResult.Ok) add(MyPage.Sharing)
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
            if (server != null) {
                LaunchedEffect(server) {
                    when (server.sessions.authorized { server.api.myPhoneNumber(it) }) {
                        is ApiResult.Ok -> numberServed = true
                        is ApiResult.Failure -> numberServed = false
                        is ApiResult.NetworkError -> Unit
                    }
                }
            }
            val phonebook = contacts?.phonebook
            if (phonebook != null) {
                LaunchedEffect(phonebook) {
                    when (phonebook.service.list()) {
                        is ApiResult.Ok -> phonebookServed = true
                        is ApiResult.Failure -> phonebookServed = false
                        is ApiResult.NetworkError -> Unit
                    }
                }
            }
            // 통화가 켜진 사용자에게만 「전화 기록」을 둔다.
            val reportsServed = LocalReports.current != null
            val lock = LocalAppLock.current
            val served = peerPages + listOfNotNull(MyPage.History.takeIf { historyServed }, MyPage.Pcs.takeIf { pcsServed }, MyPage.MyNumber.takeIf { numberServed && identity == false }, MyPage.PhoneRecords.takeIf { phones != null }, MyPage.Phonebook.takeIf { phonebookServed }, MyPage.Report.takeIf { reportsServed }, MyPage.Security.takeIf { lock != null })
            // 연결 목록을 켠 서버만 「연결된 앱 및 서비스」 줄이 칸이 된다(명세 25 §6). 받지 못하면 줄 그대로다.
            val connectRow = vaultOn && NotYet.Vault !in LocalNotYet.current
            if (connectRow) hub?.Watch()
            val open: (MyPage, String?) -> Unit = { next, inner ->
                linkedFromMy = inner == LINKED_PAGE
                editing = inner
                page = next
            }
            val connect: (@Composable () -> Unit)? = hub?.takeIf { connectRow && it.catalogOn == true && it.connectedKnown }?.let { known ->
                { MyConnectedApps(known, onConnect = { open(MyPage.ConnectedApps, null) }, onLinked = { open(MyPage.ConnectedApps, LINKED_PAGE) }) }
            }
            MyList(vaultOn, served, listScroll, connect) { open(it, null) }
        }
        MyPage.PhoneRecords -> PhoneRecordsPage { back() }
        MyPage.History -> HistoryPage { back() }
        else -> SubPage(
            when {
                p == MyPage.ConnectedApps && connectedPage(currentPage(editing)) -> connectedTitle(hub, currentPage(editing).orEmpty())
                p == MyPage.Pcs && editing == PC_NEW -> stringResource(Res.string.pc_add)
                p == MyPage.Pcs && editing?.startsWith(PC_LEVEL) == true -> stringResource(Res.string.pc_level_title)
                p == MyPage.Pcs && editing != null -> stringResource(Res.string.pc_settings)
                p == MyPage.Account && editing != null -> accountFieldTitle(editing.orEmpty())
                p == MyPage.ConnectedApps && editing == KEY_SEND -> stringResource(Res.string.vault_send)
                p == MyPage.ConnectedApps && editing == PHONE_CONTACTS_PAGE -> stringResource(Res.string.phonebook_title)
                p in VAULT_PAGES && editing == ACCESS_LOG -> stringResource(Res.string.vault_log_title)
                p == MyPage.Payments && editing == NEW_ITEM -> stringResource(Res.string.vault_card_add)
                p == MyPage.Secrets && editing == NEW_ITEM -> stringResource(Res.string.vault_secret_add)
                p == MyPage.PersonalInfo && editing == NEW_ITEM -> stringResource(Res.string.vault_info_add)
                p == MyPage.ConnectedApps && currentPage(editing)?.startsWith(CONNECT_PAGE) == true -> connectPageTitle(currentPage(editing).orEmpty())
                p == MyPage.ConnectedApps -> stringResource(p.title, pickleName)
                else -> stringResource(p.title)
            },
            onBack = { back() },
            actions = {
                if (p in VAULT_PAGES && editing == ACCESS_LOG && vault != null) LogSettingsButton(vault)
                if (p == MyPage.ConnectedApps && connectedPage(currentPage(editing))) {
                    IconButton({ closeConnect() }) { Icon(painterResource(PickleIcons.Close), stringResource(Res.string.close), Modifier.size(PickleTheme.sizes.iconMd)) }
                }
            },
        ) {
            when (p) {
                MyPage.Sharing -> SharingScreen()
                MyPage.Report -> ReportScreen()
                MyPage.Profile -> MyProfileScreen()
                MyPage.Account -> if (editing != null) {
                    AccountEditor(editing.orEmpty()) { editing = null }
                } else {
                    // 큰 글씨에서는 줄이 화면을 넘는다.
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        if (server != null) MyRow(stringResource(Res.string.account_profile_title)) { page = MyPage.Profile }
                        AccountRows(onReport = if (LocalReports.current != null) ({ page = MyPage.Report }) else null) { editing = it }
                        if (identity == true) MyRow(stringResource(Res.string.phone_identity_title)) { page = MyPage.Phone }
                        MyRow(stringResource(Res.string.my_devices)) { page = MyPage.Devices }
                        if (account != null) {
                            val status = account.login.state.collectAsState().value.status
                            LaunchedEffect(account) { account.login.refresh() }
                            if (status != null) {
                                val few = status.email != null && status.recoveryCodesLeft <= FEW_RECOVERY_CODES
                                ListRow(
                                    stringResource(Res.string.account_login),
                                    below = if (few) ({ FewCodesBadge(status.recoveryCodesLeft) }) else null,
                                    onClick = { page = MyPage.Login },
                                    trailing = { Chevron() },
                                )
                            }
                        }
                        var leaving by rememberSaveable { mutableStateOf(false) }
                        MyRow(stringResource(Res.string.sign_out)) { leaving = true }
                        if (leaving) SignOutConfirm(onDismiss = { leaving = false }, onSignOut)
                        val deletion = LocalAccountDeletion.current
                        if (deletion != null && produceState(false, deletion) { value = deletion.enabled() }.value) {
                            MyRow(stringResource(Res.string.deletion_row)) { page = MyPage.DeleteAccount }
                        }
                    }
                }
                MyPage.DeleteAccount -> AccountDeletionScreen()
                MyPage.MyNumber -> if (server != null) MyNumberPage(server)
                MyPage.Phone -> if (server != null) PhoneIdentityPage(server)
                MyPage.Login -> if (account != null) {
                    // 다시 로그인해 곧바로 돌아온 때에는 아직 읽지 않았다.
                    LaunchedEffect(account) { account.login.refresh() }
                    AccountLoginPage(account)
                }
                MyPage.Devices -> DeviceList(loadDevices, onSignOut)
                MyPage.Privacy -> {
                    val documents: @Composable () -> Unit = {
                        MyRow(stringResource(Res.string.safety_title)) { page = MyPage.Safety }
                        MyRow(stringResource(Res.string.my_terms)) { page = MyPage.Terms }
                        MyRow(stringResource(Res.string.privacy_title)) { page = MyPage.PrivacyPolicy }
                        MyRow(stringResource(Res.string.vault_proof_title)) { page = MyPage.VaultProof }
                    }
                    if (server != null) DataPrivacyScreen(documents) else documents()
                }
                MyPage.Terms -> Document(Res.string.terms_body)
                MyPage.PrivacyPolicy -> Document(Res.string.privacy_body)
                MyPage.Safety -> Document(Res.string.safety_body)
                MyPage.VaultProof -> Document(Res.string.vault_proof_body, vault?.publicSources?.let { stringResource(Res.string.vault_proof_sources, it.first, it.second) })
                MyPage.Notifications -> NotificationPage(notifications, pickleName)
                MyPage.Display -> LocalDisplay.current?.let { DisplayPage(it) }
                MyPage.Language -> LocalDisplay.current?.let { LanguagePage(it) }
                MyPage.Widget -> LocalWidgetPin.current?.let { WidgetScreen(pickleName, it) }
                MyPage.Security -> LocalAppLock.current?.let { SecurityPage(it) }
                MyPage.Permission -> PermissionScreen(pickleName, permission, onTalk)
                MyPage.ConnectedApps -> if (vault != null && hub != null) ConnectedApps(vault, editing, onSignOut, hub, pickleName) { editing = it }
                MyPage.Payments -> if (vault != null) DeviceLocked(stringResource(p.title), onDenied = { back() }) { PaymentMethods(vault, editing) { editing = it } }
                MyPage.Never -> if (contacts != null) NeverPage(contacts)
                MyPage.Facts -> if (contacts != null) KnownByPickle({ (contacts.service.facts() as? ApiResult.Ok)?.value?.isEmpty() == true }) { FactsPage(contacts) }
                MyPage.Blocked -> if (contacts != null) BlockedPage(contacts)
                MyPage.Phonebook -> contacts?.phonebook?.let { PhonebookPage(it, rememberPhonebook(it)) }
                MyPage.Pcs -> if (pcs != null) PcPages(pcs, editing) { editing = it }
                MyPage.Secrets -> if (vault != null) DeviceLocked(stringResource(p.title), onDenied = { back() }) { SecretItems(vault, editing) { editing = it } }
                MyPage.PersonalInfo -> if (vault != null) DeviceLocked(stringResource(p.title), onDenied = { back() }) { PersonalInfo(vault, editing) { editing = it } }
                else -> Unit
            }
        }
    }
}

@Composable
private fun SignOutConfirm(onDismiss: () -> Unit, onSignOut: () -> Unit) {
    PickleConfirmDialog(
        title = stringResource(Res.string.devices_sign_out_confirm),
        message = stringResource(Res.string.devices_sign_out_message),
        confirm = stringResource(Res.string.sign_out),
        onConfirm = { onDismiss(); onSignOut() },
        onDismiss = onDismiss,
        dismiss = stringResource(Res.string.cancel),
        danger = true,
    )
}

/** 저장한 번호를 보이고 바꾸거나 지운다. */
@Composable
private fun MyNumberPage(server: ProactiveServer) {
    var attempt by remember { mutableIntStateOf(0) }
    var loaded by remember { mutableStateOf<MyPhoneNumber?>(null) }
    var failed by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(attempt) {
        failed = false
        when (val r = server.sessions.authorized { server.api.myPhoneNumber(it) }) {
            is ApiResult.Ok -> loaded = r.value
            else -> failed = true
        }
    }
    val current = loaded
    Box(Modifier.fillMaxSize()) {
        when {
            current != null -> Column(Modifier.fillMaxWidth().padding(PickleTheme.spacing.screenHorizontal), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                MyNumberInput(server, initial = current.number.orEmpty()) { loaded = MyPhoneNumber(it) }
                if (current.number != null) {
                    PickleButton(
                        stringResource(Res.string.phone_delete),
                        { scope.launch { if (server.sessions.authorized { server.api.deleteMyPhoneNumber(it) } is ApiResult.Ok) loaded = MyPhoneNumber() } },
                        Modifier.fillMaxWidth(),
                        ButtonKind.TextDanger,
                    )
                }
            }
            failed -> LoadFailed(stringResource(Res.string.phone_my_number_failed), { attempt++ })
            else -> Progress(Modifier.align(Alignment.Center))
        }
    }
}

@Composable
private fun MyList(hasVault: Boolean, peerPages: Set<MyPage>, scroll: ScrollState, connect: (@Composable () -> Unit)?, onOpen: (MyPage) -> Unit) {
    val notYet = LocalNotYet.current
    val widgets = LocalWidgetPin.current != null
    Column(Modifier.fillMaxSize()) {
        TabTitle(Res.string.tab_my)
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(scroll)) {
            UsageCard()
            for ((section, all) in MY_SECTIONS) {
                val rows = all.filterNot { (_, row) ->
                    needs(row) in notYet || (row in HIDDEN_UNTIL_READY && row !in peerPages) || (row == MyPage.Widget && !widgets)
                }
                if (rows.isEmpty()) continue
                SectionTitle(stringResource(section))
                for ((label, row) in rows) {
                    val open = (hasVault || row !in VAULT_PAGES) && (row !in PEER_PAGES || row in peerPages)
                    if (row == MyPage.ConnectedApps && connect != null) {
                        connect()
                    } else {
                        MyRow(stringResource(label), if (open) ({ onOpen(row) }) else null)
                    }
                }
            }
            val feedbackEmail = LocalFeedbackEmail.current
            val support = feedbackEmail != null || MyPage.Report in peerPages
            if (support) {
                val uris = LocalUriHandler.current
                SectionTitle(stringResource(Res.string.my_support))
                if (MyPage.Report in peerPages) MyRow(stringResource(Res.string.report_title)) { onOpen(MyPage.Report) }
                if (feedbackEmail != null) MyRow(stringResource(Res.string.my_feedback)) { runCatching { uris.openUri(feedbackUri(feedbackEmail)) } }
            }
            val version = LocalAppVersion.current
            Text(
                stringResource(Res.string.my_app_version, version.name, version.build),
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
private fun Document(body: StringResource, more: String? = null) {
    Text(
        listOfNotNull(stringResource(body), more).joinToString("\n\n"),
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

/** 기기 하나(id) 또는 다른 기기 모두(null)를 로그아웃한다. 없으면 목록은 읽기만이다. */
val LocalDeviceSignOut = staticCompositionLocalOf<(suspend (String?) -> Boolean)?> { null }

/** 로그인된 기기: 하나씩·다른 기기 모두 로그아웃, 그 아래 「이 기기에서 로그아웃」. */
@Composable
private fun DeviceList(loadDevices: suspend () -> List<LoggedInDevice>?, onSignOut: () -> Unit) {
    var attempt by remember { mutableIntStateOf(0) }
    var state by remember { mutableStateOf<DevicesState>(DevicesState.Loading) }
    var confirming by rememberSaveable { mutableStateOf(false) }
    val signOutOther = LocalDeviceSignOut.current
    // 빈 글은 다른 기기 모두.
    var target by rememberSaveable { mutableStateOf<String?>(null) }
    LaunchedEffect(attempt) {
        state = DevicesState.Loading
        state = loadDevices()?.let { DevicesState.Loaded(it) } ?: DevicesState.Failed
    }
    val current = (state as? DevicesState.Loaded)?.items?.firstOrNull { it.current }?.model
    // 되돌릴 수 없는 동작이라 다른 줄과 떨어뜨린다. 목록을 못 받아도 로그아웃은 할 수 있다.
    val signOut: @Composable () -> Unit = {
        PickleButton(
            if (current != null) stringResource(Res.string.devices_sign_out_named, current) else stringResource(Res.string.devices_sign_out),
            { confirming = true },
            Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.lg),
            kind = ButtonKind.TextDanger,
        )
    }
    when (val s = state) {
        is DevicesState.Loaded -> LazyColumn(Modifier.fillMaxSize()) {
            items(s.items, key = { it.id }) { d -> DeviceRow(d, if (signOutOther == null || !d.removable) null else ({ target = d.id })) }
            if (signOutOther != null && s.items.any { it.removable }) {
                item {
                    PickleButton(
                        stringResource(Res.string.devices_sign_out_others),
                        { target = "" },
                        Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
                        kind = ButtonKind.Outline,
                    )
                }
            }
            item { signOut() }
        }
        else -> Column(Modifier.fillMaxSize()) {
            Box(Modifier.weight(1f).fillMaxWidth()) {
                if (s == DevicesState.Failed) {
                    LoadFailed(stringResource(Res.string.devices_error), { attempt++ })
                } else {
                    Progress(Modifier.align(Alignment.Center))
                }
            }
            signOut()
        }
    }
    if (confirming) {
        SignOutConfirm(onDismiss = { confirming = false }, onSignOut)
    }
    val chosen = target
    if (chosen != null && signOutOther != null) {
        OtherSignOutConfirm(
            name = (state as? DevicesState.Loaded)?.items?.firstOrNull { it.id == chosen }?.model,
            all = chosen.isEmpty(),
            signOut = { signOutOther(chosen.ifEmpty { null }) },
            onDone = {
                target = null
                attempt++
            },
            onDismiss = { target = null },
        )
    }
}

@Composable
private fun OtherSignOutConfirm(name: String?, all: Boolean, signOut: suspend () -> Boolean, onDone: () -> Unit, onDismiss: () -> Unit) {
    var sending by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    PickleConfirmDialog(
        title = if (all) stringResource(Res.string.devices_sign_out_others_confirm)
        else stringResource(Res.string.devices_sign_out_other_confirm, name ?: stringResource(Res.string.devices_unknown)),
        message = if (failed) stringResource(Res.string.devices_sign_out_failed) else null,
        confirm = stringResource(Res.string.sign_out),
        onConfirm = {
            sending = true
            scope.launch {
                if (signOut()) onDone() else failed = true
                sending = false
            }
        },
        onDismiss = onDismiss,
        dismiss = stringResource(Res.string.cancel),
        danger = true,
        confirmEnabled = !sending,
    )
}

/** 남이 이 기기를 로그아웃시킨 까닭(명세 21 §16.26). */
@Composable
internal fun SignedOutNotice(reason: SignOutReason, onDismiss: () -> Unit) {
    PickleConfirmDialog(
        title = stringResource(
            when (reason) {
                SignOutReason.OtherDevice -> Res.string.signed_out_remote
                SignOutReason.TooManyDevices -> Res.string.signed_out_limit
                SignOutReason.Protection -> Res.string.signed_out_protection
            },
        ),
        message = if (reason == SignOutReason.TooManyDevices) null else stringResource(Res.string.signed_out_protection_hint),
        confirm = null,
        onConfirm = {},
        onDismiss = onDismiss,
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DeviceRow(d: LoggedInDevice, onSignOut: (() -> Unit)?) {
    Column(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)) {
        Column(Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.row).padding(vertical = PickleTheme.spacing.sm)) {
            // 큰 글씨·좁은 화면에서 「이 기기」는 눌려 깨지지 않고 다음 줄로 간다.
            FlowRow(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm), itemVerticalAlignment = Alignment.CenterVertically) {
                Text(d.model ?: stringResource(Res.string.devices_unknown), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
                if (d.current) Text(stringResource(Res.string.devices_current), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            }
            val details = listOfNotNull(
                d.appVersion?.let { stringResource(Res.string.devices_app_version, it) },
                if (d.current) stringResource(Res.string.devices_in_use)
                else d.lastSeenAt?.let(::createdLabel)?.let { stringResource(Res.string.devices_last_seen, it) },
            )
            if (details.isNotEmpty()) {
                Text(details.joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (onSignOut != null) PickleButton(stringResource(Res.string.sign_out), onSignOut, kind = ButtonKind.TextDanger)
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    }
}

private sealed interface SettingState {
    data object Loading : SettingState
    data object Failed : SettingState
    data class Loaded(val on: Boolean, val peer: Boolean?, val all: Boolean?, val progress: Boolean?, val friendRequest: Boolean?, val friendAccept: Boolean?, val quiet: QuietHours?, val marketing: Boolean?) : SettingState
}

/** 「작업 끝」·「작업 진행」·「피클 대화」 켜기·끄기. */
@Composable
private fun NotificationPage(setting: NotificationSetting, pickleName: String) {
    var attempt by remember { mutableIntStateOf(0) }
    var state by remember { mutableStateOf<SettingState>(SettingState.Loading) }
    val showsProgress = LocalNotifier.current.showsTaskProgress
    LaunchedEffect(attempt) {
        state = SettingState.Loading
        state = setting.load()?.let { SettingState.Loaded(it, setting.loadPeer(), setting.loadAll(), if (showsProgress) setting.loadProgress() else null, setting.loadFriendRequest(), setting.loadFriendAccept(), setting.loadQuiet(), setting.loadMarketing()) } ?: SettingState.Failed
    }
    Box(Modifier.fillMaxSize()) {
        when (val s = state) {
            SettingState.Loading -> Progress(Modifier.align(Alignment.Center))
            SettingState.Failed -> LoadFailed(stringResource(Res.string.notifications_error), { attempt++ })
            is SettingState.Loaded -> Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState())) {
                var all by remember(s) { mutableStateOf(s.all ?: true) }
                DeviceBlockedNotice()
                if (s.all != null) AllNotificationsSwitch(all, setting.saveAll) { all = it }
                NotificationSwitch(Res.string.notifications_task_done, NotificationKind.TaskDone, s.on, setting.save, all)
                s.progress?.let { NotificationSwitch(Res.string.notifications_progress, NotificationKind.TaskProgress, it, setting.saveProgress, all) }
                s.peer?.let { NotificationSwitch(Res.string.notifications_peer, NotificationKind.Peer, it, setting.savePeer, all, pickleName) }
                s.friendRequest?.let { NotificationSwitch(Res.string.notifications_friend_request, NotificationKind.Friend, it, setting.saveFriendRequest, all) }
                s.friendAccept?.let { NotificationSwitch(Res.string.notifications_friend_accept, NotificationKind.Friend, it, setting.saveFriendAccept, all) }
                s.quiet?.let { QuietHoursRows(it, setting.saveQuiet) }
                s.marketing?.let { MarketingSwitch(it, setting.saveMarketing) }
                LocalAppLock.current?.let { lock -> SwitchRow(stringResource(Res.string.notifications_hide_content), checked = lock.hideNotifications || lock.enabled, onCheckedChange = lock::chooseHideNotifications, enabled = !lock.enabled) }
            }
        }
    }
}

@Composable
private fun DeviceBlockedNotice() {
    val notifier = LocalNotifier.current
    var block by remember { mutableStateOf(notifier.blockedSettings()) }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { block = notifier.blockedSettings() }
    val open = block ?: return
    Column(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        ErrorBox(stringResource(Res.string.notifications_device_blocked))
        PickleButton(stringResource(Res.string.phonebook_open_settings), open, Modifier.fillMaxWidth(), ButtonKind.Outline)
    }
}

/** 기기의 알림 설정과는 따로인 동의라 막힘 안내를 두지 않는다. */
@Composable
private fun MarketingSwitch(initial: Boolean, save: suspend (Boolean) -> Boolean) {
    var on by remember { mutableStateOf(initial) }
    var saving by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    SwitchRow(
        stringResource(Res.string.notifications_marketing),
        checked = on,
        onCheckedChange = { next ->
            on = next
            saving = true
            scope.launch {
                if (!save(next)) on = !next
                saving = false
            }
        },
        enabled = !saving,
    )
}

/** 누르면 바로 저장하고, 실패하면 이전 값으로 돌린다. 기기에서 막힌 알림은 누르면 그것을 푸는 설정을 연다. */
@Composable
private fun NotificationSwitch(label: StringResource, kind: NotificationKind, initial: Boolean, save: suspend (Boolean) -> Boolean, allowed: Boolean, labelArg: String? = null) {
    val text = if (labelArg == null) stringResource(label) else stringResource(label, labelArg)
    val notifier = LocalNotifier.current
    var block by remember { mutableStateOf(notifier.unblock(kind)) }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { block = notifier.unblock(kind) }
    var on by remember { mutableStateOf(initial) }
    var saving by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    block?.let { settings ->
        ListRow(
            text,
            detail = stringResource(Res.string.notifications_device_off),
            onClick = settings,
            trailing = { Chevron() },
        )
        return
    }
    SwitchRow(
        text,
        checked = on && allowed,
        onCheckedChange = { next ->
            val before = on
            on = next
            saving = true
            failed = false
            scope.launch {
                if (!save(next)) {
                    on = before
                    failed = true
                } else if (!next && kind == NotificationKind.TaskProgress) {
                    notifier.clearTaskProgress()
                }
                saving = false
            }
        },
        enabled = allowed && !saving,
    )
    if (failed) ErrorBox(stringResource(Res.string.notifications_save_error), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md))
}

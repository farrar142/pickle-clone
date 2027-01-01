package app.pickleclone.ui

import androidx.compose.ui.platform.LocalFocusManager
import app.pickleclone.ui.resources.menu_back
import app.pickleclone.ui.resources.chat_menu
import app.pickleclone.ui.call.PhoneRecordScreen
import app.pickleclone.ui.call.LocalPhoneViewOnly
import app.pickleclone.ui.call.LocalOpenMenu
import app.pickleclone.protocol.SearchWalk
import app.pickleclone.designsystem.LocalHeaderLeading
import org.jetbrains.compose.resources.painterResource
import androidx.compose.runtime.key
import androidx.compose.material3.IconButton
import androidx.compose.material3.Icon
import app.pickleclone.call.CallPhase
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.AlertDialog
import app.pickleclone.ui.resources.incoming_call_cancel
import app.pickleclone.ui.resources.incoming_call_confirm
import app.pickleclone.ui.resources.incoming_call_ask
import androidx.compose.runtime.rememberCoroutineScope
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import app.pickleclone.protocol.openCodeCard
import app.pickleclone.protocol.typedLoginCode
import kotlinx.coroutines.launch
import app.pickleclone.designsystem.OverlayScreen
import app.pickleclone.ui.call.PhoneVerifyHost
import app.pickleclone.ui.call.rememberPhoneIdentity
import app.pickleclone.ui.basics.LocalTaskNav
import app.pickleclone.ui.basics.TaskDetailScreen
import app.pickleclone.ui.basics.TaskNav
import app.pickleclone.ui.basics.rememberHistoryServed
import app.pickleclone.ui.dictation.LocalDictation
import app.pickleclone.ui.peer.AskPickle
import app.pickleclone.ui.peer.LocalAskPickle
import app.pickleclone.ui.peer.PeerPage
import app.pickleclone.ui.peer.InviteLinksPage
import app.pickleclone.ui.peer.talks
import app.pickleclone.ui.resources.takeover_reopen_message
import app.pickleclone.ui.resources.invite_link_title
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.gestures.detectTapGestures
import app.pickleclone.ui.call.LocalOpenPhoneRecord
import app.pickleclone.ui.peer.LocalPeerTalkScreens
import app.pickleclone.ui.basics.currentMonth
import app.pickleclone.ui.basics.SearchScreen
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ChatSearch
import androidx.compose.ui.platform.LocalUriHandler
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.distinctUntilChanged
import app.pickleclone.vault.TransferSignal
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import app.pickleclone.designsystem.BottomTab
import app.pickleclone.designsystem.BottomTabs
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ArchiveEngine
import app.pickleclone.protocol.ArchiveState
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatMemory
import app.pickleclone.protocol.ChatState
import app.pickleclone.vault.containsCardNumber
import app.pickleclone.protocol.ConnectionState
import app.pickleclone.protocol.ViewerState
import app.pickleclone.ui.call.CollapsedCallCard
import app.pickleclone.ui.call.LocalCall
import app.pickleclone.ui.call.rememberCallsEnabled
import app.pickleclone.ui.call.rememberStartCall
import app.pickleclone.ui.widget.WidgetOpen
import app.pickleclone.ui.widget.LocalWidgetRequests
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.pickleclone.ui.live.TakeoverCardActions
import app.pickleclone.ui.peer.ContactsTab
import app.pickleclone.ui.peer.InviteLinkButton
import app.pickleclone.ui.peer.LeaveGuard
import app.pickleclone.ui.peer.LocalContacts
import app.pickleclone.ui.peer.LocalLeaveGuard
import app.pickleclone.ui.peer.PeerCardActions
import app.pickleclone.ui.proactive.BubbleExtras
import app.pickleclone.ui.proactive.ExploreTab
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.LocalSayInChat
import app.pickleclone.ui.proactive.PickleProfile
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.empty_explore
import app.pickleclone.ui.resources.permission_talk_example
import app.pickleclone.ui.resources.tab_archive
import app.pickleclone.ui.resources.tab_chat
import app.pickleclone.ui.resources.tab_contacts
import app.pickleclone.ui.resources.tab_explore
import app.pickleclone.ui.resources.tab_my
import app.pickleclone.vault.Vault
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource
import app.pickleclone.ui.resources.errand_view
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.ButtonKind

internal val AppTab.icon: PickleIcons.Tab
    get() = when (this) {
        AppTab.Chat -> PickleIcons.Tab.Chat
        AppTab.Explore -> PickleIcons.Tab.Explore
        AppTab.Archive -> PickleIcons.Tab.Archive
        AppTab.My -> PickleIcons.Tab.My
    }

internal val AppTab.label: StringResource
    get() = when (this) {
        AppTab.Chat -> Res.string.tab_chat
        AppTab.Explore -> Res.string.tab_explore
        AppTab.Archive -> Res.string.tab_archive
        AppTab.My -> Res.string.tab_my
    }

/** 아래 탭 막대와 탭마다의 화면. 채팅 탭에 다른 기능을 끼우는 곳도 여기다. */
@Composable
fun ChatHomeScreen(
    pickleName: String?,
    state: ChatState,
    onSend: (String) -> Unit,
    onChoose: (messageId: String, choiceId: String) -> Unit,
    onSignOut: () -> Unit,
    onRetry: (clientId: String) -> Unit = {},
    rejections: SendRejections = SendRejections(),
    memory: ChatMemory = object : ChatMemory {},
    archive: ArchiveState = ArchiveState(loaded = true),
    viewer: ViewerState? = null,
    archiveActions: ArchiveActions = ArchiveActions(),
    cards: CardsUi = CardsUi(),
    /** 커질 때마다 채팅 탭으로 돌아간다(알림에서 들어올 때). */
    chatRequests: Int = 0,
    /** 로그인된 기기 목록. 못 받으면 null. */
    loadDevices: suspend () -> List<app.pickleclone.protocol.LoggedInDevice>? = { emptyList() },
    /** 채팅에서 가야 할 카드(허락 알림). 옮긴 뒤 [onCardFocused] 를 부른다. */
    focusCardId: String? = null,
    onCardFocused: () -> Unit = {},
    notifications: NotificationSetting = NotificationSetting(),
    permission: PermissionUi = PermissionUi(),
    /** 가장 오래된 말풍선 앞의 대화를 불러온다. */
    onLoadOlder: () -> Unit = {},
    /** 지난 대화 검색. 서버에 없으면 null. */
    find: ChatSearch? = null,
    window: ChatWindowActions = ChatWindowActions(),
) {
    // 카드에 넣던 값. 탭을 오가도 남고, 로그아웃으로 이 화면이 내려가면 없어진다. 저장 상태에는 넣지 않는다.
    val cardDrafts = remember { CardDrafts() }
    androidx.compose.runtime.LaunchedEffect(state.cards) {
        state.cards.values.forEach { snapshot ->
            val card = snapshot.state as? kotlinx.serialization.json.JsonObject ?: return@forEach
            val status = (card["status"] as? kotlinx.serialization.json.JsonPrimitive)?.content
            if (status != null && status != "open") (card["requestId"] as? kotlinx.serialization.json.JsonPrimitive)?.content?.let(cardDrafts::drop)
        }
    }
    var tab by rememberSaveable { mutableStateOf(AppTab.Chat) }
    // 입력창 초안은 탭을 오가도 남는다.
    var draft by rememberSaveable { mutableStateOf(memory.draft()) }
    // 앱을 다시 켜도 남는다. 카드 번호가 든 글은 기기에 두지 않는다(명세 03 §6).
    androidx.compose.runtime.LaunchedEffect(draft) { memory.saveDraft(if (containsCardNumber(draft)) "" else draft) }
    // 화면 카드로 다른 탭을 열었으면 그 카드. 거기서 뒤로 가면 카드가 있는 채팅이다(명세 16 §3).
    var chatCard by rememberSaveable { mutableStateOf<String?>(null) }
    var resultFocus by rememberSaveable { mutableStateOf<String?>(null) }
    val backToChat = {
        resultFocus = chatCard?.takeIf { it.isNotEmpty() }
        chatCard = null
        tab = AppTab.Chat
    }
    // 왼쪽 메뉴와, 거기서만 여는 연락처. 둘 다 탭 위를 덮는다.
    var menu by rememberSaveable { mutableStateOf(false) }
    var contacts by rememberSaveable { mutableStateOf(false) }
    // 검색 화면에 채워 둘 낱말. null 이면 닫혀 있다.
    var search by rememberSaveable { mutableStateOf<String?>(null) }
    // 메뉴나 검색에서 연 용건·전화 기록.
    var openKind by rememberSaveable { mutableStateOf<String?>(null) }
    var openId by rememberSaveable { mutableStateOf("") }
    // 검색에서 들어간 대화의 결과를 오가는 자리.
    var walk by remember { mutableStateOf<SearchWalk?>(null) }
    // 저장할 것이 남은 화면이 있으면 탭을 옮기기 전에 묻는다.
    val leaveGuard = remember { LeaveGuard() }
    val example = stringResource(Res.string.permission_talk_example)
    val ownName = appName()
    androidx.compose.runtime.LaunchedEffect(chatRequests) {
        if (chatRequests > 0) leaveGuard.tryLeave {
            tab = AppTab.Chat
            contacts = false
        }
        if (chatRequests > 0) archiveActions.onCloseViewer()
    }
    // 추가 링크로 들어오면 연락처가 「추가 확인」을 띄운다.
    val pendingContact = LocalContacts.current?.pendingContact?.collectAsState()?.value
    androidx.compose.runtime.LaunchedEffect(pendingContact) {
        if (pendingContact != null) {
            contacts = true
            chatCard = null
            archiveActions.onCloseViewer()
        }
    }
    // 시작 탭이 아니면 뒤로 가기는 채팅 탭으로(앱을 닫지 않는다).
    BackHandler(enabled = tab != AppTab.Chat && viewer == null) { leaveGuard.tryLeave { if (chatCard != null) backToChat() else tab = AppTab.Chat } }
    // md 시트가 열려 있으면 뒤로 가기는 시트만 닫는다.
    BackHandler(enabled = viewer != null) { archiveActions.onCloseViewer() }
    // 아래 탭을 바꾸면 통화가 끝난다(명세 07 §12). 통화는 채팅 탭에서만 건다.
    val call = LocalCall.current
    androidx.compose.runtime.LaunchedEffect(tab) { if (tab != AppTab.Chat) call?.calls?.end() else chatCard = null }
    val callsEnabled = rememberCallsEnabled(state.connection == ConnectionState.Online)
    val ready = LocalProactive.current.ready
    var profile by rememberSaveable { mutableStateOf(false) }
    var info by rememberSaveable { mutableStateOf(false) }
    // 대화 알림(명세 21 §16.1). 옛 서버면 null 이다.
    var chatAlerts by remember { mutableStateOf<Boolean?>(null) }
    androidx.compose.runtime.LaunchedEffect(state.helloCount, info) { notifications.loadChat()?.let { chatAlerts = it } }
    androidx.compose.runtime.LaunchedEffect(chatRequests) { if (chatRequests > 0) { profile = false; info = false } }
    // 키 일 때문에 다시 로그인한 사람은 키 설정을 닫으면 보던 「나의 피클」 화면으로 돌아간다.
    var myPage by remember { mutableStateOf<String?>(null) }
    var myStart by rememberSaveable { mutableStateOf<String?>(null) }
    var contactsStart by remember { mutableStateOf<AppScreen?>(null) }
    // 열어 둔 진행 내역. 「한 일」에서는 작업 id, 채팅의 작업 카드에서는 카드 id 를 안다.
    var taskId by rememberSaveable { mutableStateOf<String?>(null) }
    var taskCardId by rememberSaveable { mutableStateOf<String?>(null) }
    var taskTitle by rememberSaveable { mutableStateOf("") }
    val taskOpen = taskId != null || taskCardId != null
    val closeTask = {
        taskId = null
        taskCardId = null
    }
    val taskNav = TaskNav({ id, title ->
        taskId = id
        taskTitle = title
    }, taskOpen)
    val openTaskCard: ((String, String) -> Unit)? = if (LocalProactive.current.server == null) {
        null
    } else {
        { card, title ->
            taskCardId = card
            taskTitle = title
        }
    }
    val historyServed = rememberHistoryServed()
    var contactsStartId by remember { mutableStateOf<String?>(null) }
    val feedbackEmail = LocalFeedbackEmail.current
    // 덮은 화면을 모두 걷는다(밖에서 들어올 때).
    var inviting by rememberSaveable { mutableStateOf(false) }
    val uncover = {
        inviting = false
        search = null
        menu = false
        contacts = false
        openKind = null
        walk = null
    }
    // 위젯에서 눌렀으면 잠금이 풀리고 앞에 온 뒤에 채팅 탭으로 간다. 통화 요청은 채팅 탭이 쓴다.
    val widgetRequests = LocalWidgetRequests.current
    val widgetRequest = widgetRequests?.pending?.collectAsState()?.value
    val locked = LocalAppLock.current?.locked == true
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    androidx.compose.runtime.LaunchedEffect(widgetRequest, locked, lifecycle) {
        if (widgetRequest == null || locked) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            leaveGuard.tryLeave {
                tab = AppTab.Chat
                uncover()
            }
            archiveActions.onCloseViewer()
            profile = false
            if (widgetRequest.open == WidgetOpen.Chat) widgetRequests.take(widgetRequest)
        }
    }
    // 알림에서 들어오면 검색과 옛 구간을 닫고 최신 구간을 본다.
    androidx.compose.runtime.LaunchedEffect(chatRequests, focusCardId) {
        if (chatRequests > 0 || focusCardId != null) {
            search = null
            menu = false
            openKind = null
            walk = null
            closeTask()
            window.onClose()
        }
    }
    val contactsUi = LocalContacts.current
    // 추가 대화 API 가 없는 옛 서버(404)에서는 대화 목록을 두지 않는다.
    var talksServed by rememberSaveable { mutableStateOf(false) }
    androidx.compose.runtime.LaunchedEffect(contactsUi, state.helloCount) {
        when (val r = contactsUi?.talks?.groups() ?: return@LaunchedEffect) {
            is ApiResult.Ok -> talksServed = true
            is ApiResult.Failure -> if (r.status == 404) talksServed = false
            is ApiResult.NetworkError -> Unit
        }
    }
    val talks = contactsUi?.talks?.takeIf { talksServed }
    val incomingUi = LocalIncoming.current
    val incoming = incomingUi?.pending?.collectAsState()?.value
    val attachments = LocalAttachments.current
    var askCall by rememberSaveable { mutableStateOf(false) }
    androidx.compose.runtime.LaunchedEffect(incoming) {
        val got = incoming ?: return@LaunchedEffect
        // 링크 하나로 하던 통화가 끊기지 않게, 통화 중에는 탭을 옮기지 않는다.
        val inCall = call?.calls?.state?.value.let { it != null && it.phase != CallPhase.Ended }
        if (!(inCall && got == Incoming.Account)) {
            chatCard = null
            archiveActions.onCloseViewer()
            profile = false
            inviting = false
            closeTask()
            window.onClose()
            leaveGuard.tryLeave {
                uncover()
                if (got == Incoming.Account) {
                    myStart = MY_ACCOUNT_PAGE
                    tab = AppTab.My
                } else {
                    tab = AppTab.Chat
                }
                if (got == Incoming.Call && !inCall) askCall = true
                if (got is Incoming.Draft) {
                    draft = listOf(draft, got.text).filter { it.isNotBlank() }.joinToString("\n")
                    if (got.files.isNotEmpty()) attachments?.tray?.addShared(got.files)
                }
            }
        }
        incomingUi.consumed(got)
    }
    androidx.compose.runtime.LaunchedEffect(chatRequests) {
        if (chatRequests > 0) {
            menu = false
            openKind = null
            inviting = false
        }
    }
    // 연락처로 가는 알림·링크는 위를 덮은 화면을 닫는다.
    androidx.compose.runtime.LaunchedEffect(pendingContact) {
        if (pendingContact != null) {
            profile = false
            search = null
            closeTask()
            menu = false
            openKind = null
            inviting = false
        }
    }
    val uris = LocalUriHandler.current
    val display = LocalDisplay.current
    val accountProfile = LocalAccountProfile.current != null
    val reports = LocalReports.current
    val securityServed = LocalAppLock.current != null
    val phoneServed = rememberPhoneIdentity(LocalProactive.current.server, state.helloCount) == true
    // 연결해 둔 휴대폰은 앱을 열 때 달라진 주소록을 올린다(명세 17 §6).
    val phonebook = contactsUi?.phonebook?.takeIf { phoneServed }
    if (phonebook != null) {
        val scope = rememberCoroutineScope()
        LifecycleEventEffect(Lifecycle.Event.ON_START) { scope.launch { phonebook.sync.reopen() } }
    }
    val usageOn = LocalUsage.current?.state?.enabled == true
    val screens = buildSet {
        add(AppScreen.Archive)
        if (usageOn) add(AppScreen.Usage)
        if (LocalContacts.current != null) addAll(listOf(AppScreen.Contacts, AppScreen.ContactAdd, AppScreen.Invite, AppScreen.Contact, AppScreen.Sharing))
        if (NotYet.Notifications !in LocalNotYet.current) add(AppScreen.Notifications)
        if (display != null) add(AppScreen.Display)
        if (feedbackEmail != null) add(AppScreen.Feedback)
        if (historyServed) add(AppScreen.History)
        if (accountProfile) addAll(listOf(AppScreen.Account, AppScreen.Pickle))
        if (find != null) add(AppScreen.Search)
        if (talks != null) add(AppScreen.Conversations)
        if (reports != null) add(AppScreen.Report)
        if (phoneServed) add(AppScreen.Phone)
        if (phonebook != null) add(AppScreen.Phonebook)
        if (cards.vault != null && ready.connections) add(AppScreen.Connections)
        if (securityServed) add(AppScreen.Security)
        add(AppScreen.Rewind)
    }
    val openScreen: (AppScreen, String?, String?) -> Unit = { screen, contactId, cardId ->
        when (screen) {
            AppScreen.Conversations -> menu = true
            AppScreen.Rewind -> Unit // 확인 창은 카드가 말의 id 로 바로 연다.
            AppScreen.Archive -> tab = AppTab.Archive
            // 사용량 카드는 「나의 피클」 첫 화면 맨 위에 있다.
            AppScreen.Usage -> {
                myStart = null
                tab = AppTab.My
            }
            AppScreen.Report -> {
                myStart = MY_REPORT_PAGE
                tab = AppTab.My
            }
            AppScreen.Contacts, AppScreen.ContactAdd, AppScreen.Invite, AppScreen.Contact -> {
                contactsStart = screen
                contactsStartId = contactId
                contacts = true
            }
            AppScreen.Account -> {
                myStart = MY_ACCOUNT_PAGE
                tab = AppTab.My
            }
            AppScreen.Sharing -> {
                myStart = MY_SHARING_PAGE
                tab = AppTab.My
            }
            AppScreen.Pickle -> profile = true
            AppScreen.History -> {
                myStart = MY_HISTORY_PAGE
                tab = AppTab.My
            }
            AppScreen.Notifications -> {
                myStart = MY_NOTIFICATIONS_PAGE
                tab = AppTab.My
            }
            AppScreen.Display -> {
                myStart = MY_DISPLAY_PAGE
                tab = AppTab.My
            }
            AppScreen.Security -> {
                myStart = MY_SECURITY_PAGE
                tab = AppTab.My
            }
            AppScreen.Phone -> {
                myStart = MY_PHONE_PAGE
                tab = AppTab.My
            }
            AppScreen.Phonebook -> {
                myStart = MY_PHONEBOOK_PAGE
                tab = AppTab.My
            }
            AppScreen.Connections -> {
                myStart = MY_CONNECTIONS_PAGE
                tab = AppTab.My
            }
            AppScreen.Feedback -> feedbackEmail?.let { runCatching { uris.openUri(feedbackUri(it)) } }
            // 아직 만들지 않은 화면은 [screens] 에 없어 단추가 없다.
            else -> Unit
        }
        if (tab != AppTab.Chat) chatCard = cardId.orEmpty()
    }
    // 다시 로그인했으면 하던 화면으로 돌아간다.
    val returns = LocalSignInReturn.current
    androidx.compose.runtime.SideEffect { returns?.openedFrom = chatCard }
    androidx.compose.runtime.LaunchedEffect(returns) {
        returns?.takePlace()?.let {
            chatCard = it.chatCard
            myStart = it.page
            tab = AppTab.My
        }
    }
    var sawSetup by remember { mutableStateOf(false) }
    var leaving by remember { mutableStateOf(false) }
    val setupOpen = cards.vault?.setupOpen?.collectAsState()?.value == true
    androidx.compose.runtime.LaunchedEffect(setupOpen) {
        if (setupOpen) {
            sawSetup = true
        } else if (sawSetup && !leaving) {
            cards.vault?.takePlace()?.let {
                myStart = it
                tab = AppTab.My
            }
        }
    }
    val keyboardOpen = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    val openHit: (SearchWalk) -> Unit = { next ->
        walk = next
        val hit = next.current
        when (hit.kind) {
            "chat" -> hit.seq?.let {
                search = null
                openKind = null
                tab = AppTab.Chat
                window.onOpen(it)
            }
            "peer" -> {
                openKind = "peer"
                openId = hit.errandId.orEmpty()
            }
            "phone" -> {
                openKind = "phone"
                openId = hit.phoneCallId.orEmpty()
            }
        }
    }
    val scope = rememberCoroutineScope()
    // 더 오래된 결과는 받아야 할 수 있다. 받는 중에는 다시 누르지 않는다.
    var fetching by remember { mutableStateOf(false) }
    val older: (SearchWalk) -> (() -> Unit)? = { from ->
        if (find == null || fetching || !from.hasOlder) null else ({
            fetching = true
            scope.launch {
                val next = from.older(find)
                fetching = false
                // 그사이 다른 것을 열었으면 버린다.
                if (walk == from && (from.current.kind != "chat" || tab == AppTab.Chat)) openHit(next)
            }
        })
    }
    val newer: (SearchWalk) -> (() -> Unit)? = { from -> if (from.hasNewer) ({ openHit(from.newer()) }) else null }
    val focus = LocalFocusManager.current
    val openMenu = {
        focus.clearFocus()
        menu = true
    }
    val menuButton: @Composable () -> Unit = { IconButton(openMenu) { Icon(painterResource(PickleIcons.Menu), contentDescription = stringResource(Res.string.chat_menu)) } }
    // 항목에서 「묻기」: 덮은 화면을 걷고 채팅에서 바로 보낸다.
    val askInChat: (String) -> Unit = { message ->
        profile = false
        info = false
        tab = AppTab.Chat
        window.onClose()
        onSend(message)
    }
    PhoneVerifyHost(dismiss = chatRequests) { CompositionLocalProvider(LocalFileActions provides archiveActions, LocalTaskNav provides taskNav, LocalChatRequests provides chatRequests, LocalCardDrafts provides cardDrafts, LocalSayInChat provides askInChat) { Column(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .windowInsetsPadding(WindowInsets.statusBars)
            .imePadding(),
    ) {
        Box(Modifier.weight(1f)) {
            CompositionLocalProvider(LocalHeaderLeading provides menuButton, LocalOpenMenu provides openMenu) { when (tab) {
                // 통화 걸기의 권한 런처는 채팅 탭에서만 산다. 다른 탭에 있는 동안 온 결과로 통화를 시작하지 않는다.
                AppTab.Chat -> {
                    val startCall = rememberStartCall()
                    // 통화가 되는지 답이 온 뒤에 한 번 쓴다. 걸기 전에 확인한다. 답을 못 받으면 다시 이어질 때 묻는다.
                    androidx.compose.runtime.LaunchedEffect(widgetRequest, locked, state.connection) {
                        if (widgetRequest?.open != WidgetOpen.Call || locked) return@LaunchedEffect
                        val entry = call
                        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
                            val answer = if (entry == null) null else entry.availability() ?: return@repeatOnLifecycle
                            if (widgetRequests?.take(widgetRequest) == WidgetOpen.Call && answer?.enabled == true && entry?.calls?.state?.value.let { it == null || it.phase == CallPhase.Ended }) askCall = true
                        }
                    }
                    // 통화가 꺼진 서버면 채팅만 둔다. 나중에 켜졌을 때 묻지 않는다.
                    androidx.compose.runtime.LaunchedEffect(askCall, state.connection) {
                        if (askCall && call != null && call.availability()?.enabled == false) askCall = false
                    }
                    if (askCall && startCall != null && callsEnabled) {
                        AlertDialog(
                            onDismissRequest = { askCall = false },
                            title = { Text(stringResource(Res.string.incoming_call_ask, pickleName ?: ownName)) },
                            confirmButton = {
                                TextButton(onClick = {
                                    askCall = false
                                    startCall(pickleName ?: ownName)
                                }) { Text(stringResource(Res.string.incoming_call_confirm)) }
                            },
                            dismissButton = { TextButton(onClick = { askCall = false }) { Text(stringResource(Res.string.incoming_call_cancel)) } },
                        )
                    }
                    CompositionLocalProvider(LocalOpenConnections provides { myStart = CONNECTIONS_PAGE; tab = AppTab.My }) {
                        ChatTab(pickleName, state, draft, { draft = it }, onSend, onChoose, onRetry, cards.copy(onOpenArtifact = archiveActions.onOpen, screens = screens, onOpenScreen = openScreen, onOpenSearch = { search = it }, onOpenTask = openTaskCard), resultFocus ?: focusCardId, { if (resultFocus != null) resultFocus = null else onCardFocused() }, onLoadOlder, onProfile = if (ready.schedules) ({ profile = true }) else null, startCall = startCall.takeIf { callsEnabled }, banner = { CollapsedCallCard() }, bubbleExtras = { ChatBubbleExtras(it, cards.peer.onOpen) }, window = window, onInvite = contactsUi?.let { { inviting = true } }, onInfo = { info = true }, muted = chatAlerts == false, rejections = rejections, memory = memory)
                    }
                }
                AppTab.Archive -> ArchiveTab(archive, archiveActions, pickleName = pickleName, onAsk = {
                    tab = AppTab.Chat
                    onSend(it)
                }) { seq ->
                    tab = AppTab.Chat
                    window.onOpen(seq)
                }
                AppTab.Explore -> if (ready.explore) ExploreTab(tab.label, pickleName ?: appName(), onOpenChat = { tab = AppTab.Chat }) else EmptyState(tab.label, Res.string.empty_explore)
                // 「연결 추가」에서 찾지 못한 서비스는 채팅에서 말한다.
                AppTab.My -> {
                    val say: (String) -> Unit = { message ->
                        tab = AppTab.Chat
                        window.onClose()
                        onSend(message)
                    }
                    CompositionLocalProvider(LocalSayInChat provides say) {
                        MyTab(onSignOut, loadDevices, notifications, pickleName ?: appName(), permission, vault = cards.vault, onTalk = {
                            if (draft.isBlank()) draft = example
                            tab = AppTab.Chat
                        }, startPage = myStart, onPage = {
                            myPage = it
                            myStart = null
                        }, onExit = backToChat.takeIf { chatCard != null })
                    }
                }
            } }
        }
        // 찾아간 채팅의 말에서 이전·다음 결과로.
        val walking = walk
        if (walking != null && walking.current.kind == "chat" && tab == AppTab.Chat && search == null && openKind == null && state.window?.focus == walking.current.seq) {
            SearchWalkBar(older(walking), newer(walking))
        }
        if (!keyboardOpen) TabBar(display?.tabs ?: AppTab.entries, tab) { next ->
            leaveGuard.tryLeave {
                chatCard = null
                tab = next
            }
        }
    }
    // 덮는 화면도 번호 인증·일 화면을 여는 자리 안에 있어야 한다.
    val errand = LocalPeerTalkScreens.current.errand
    val openPhone = LocalOpenPhoneRecord.current
    val openTalk: (String, String) -> Unit = { kind, id ->
        walk = null
        openKind = kind
        openId = id
    }
    if (menu) {
        BackHandler { menu = false }
        SideMenu(
            onTab = { next ->
                leaveGuard.tryLeave {
                    uncover()
                    chatCard = null
                    tab = next
                    window.onClose()
                }
            },
            onContacts = { contacts = true },
            onSearch = find?.let { { search = "" } },
            talks = talks,
            covered = openKind != null,
            onErrand = errand?.let { { id: String -> openTalk("peer", id) } },
            onPhone = openPhone?.let { { id: String -> openTalk("phone", id) } },
            onDismiss = { menu = false },
        )
    }
    if (contacts) {
        val close = {
            leaveGuard.tryLeave { contacts = false }
        }
        // 「부탁하기」: 내 말로 바로 보내고 채팅을 연다. 입력창의 글은 그대로다.
        val ask = AskPickle(pickleName ?: appName()) { message ->
            onSend(message)
            contacts = false
            menu = false
            tab = AppTab.Chat
            window.onClose()
        }
        val back: @Composable () -> Unit = { IconButton(close) { Icon(painterResource(PickleIcons.ArrowBack), contentDescription = stringResource(Res.string.menu_back)) } }
        FullScreen {
            BackHandler(onBack = close)
            CompositionLocalProvider(LocalHeaderLeading provides back, LocalLeaveGuard provides leaveGuard, LocalAskPickle provides ask) {
                ContactsTab(Res.string.tab_contacts, contactsStart, contactsStartId, onStarted = { contactsStart = null }, onExit = close)
            }
        }
    }
    // 검색은 탭 막대까지 덮는다. 대화·전화 기록은 그 위에 열려 뒤로 가면 검색이 남는다.
    val word = search
    if (word != null && find != null) {
        FullScreen {
            BackHandler { search = null }
            SearchScreen(
                find,
                pickleName ?: appName(),
                word,
                onBack = { search = null },
                onChat = { seq ->
                    search = null
                    menu = false
                    walk = null
                    tab = AppTab.Chat
                    window.onOpen(seq)
                },
                onHit = { hit ->
                    if (hit.current.kind == "chat") menu = false
                    openHit(hit)
                },
                peerOpens = errand != null,
                phoneOpens = openPhone != null,
            )
        }
    }
    val opened = openKind
    if (opened != null) {
        // 닫으면 받던 이전 결과도 버린다.
        val close = {
            openKind = null
            walk = null
        }
        val walking = walk?.takeIf { it.current.kind == opened && (if (opened == "peer") it.current.errandId else it.current.phoneCallId) == openId }
        FullScreen {
            BackHandler(onBack = close)
            Column(Modifier.fillMaxSize()) {
                Box(Modifier.weight(1f)) {
                    CompositionLocalProvider(LocalFoundLine provides walking?.current?.let { it.n ?: it.line }, LocalPhoneViewOnly provides true) {
                        key(openId) {
                            if (opened == "peer") errand?.invoke(openId, close) else PhoneRecordScreen(openId, close)
                        }
                    }
                }
                if (walking != null && (walking.hasOlder || walking.hasNewer)) SearchWalkBar(older(walking), newer(walking))
            }
        }
    }
    if (info) {
        FullScreen {
            BackHandler(enabled = viewer == null) { info = false }
            ConversationInfo(
                pickleName ?: appName(), archive, archiveActions,
                onBack = { info = false },
                alerts = chatAlerts,
                saveAlerts = { on -> notifications.saveChat(on).also { if (it) chatAlerts = on } },
                onProfile = if (ready.schedules) ({ profile = true }) else null,
                onShowInChat = { seq ->
                    info = false
                    tab = AppTab.Chat
                    window.onOpen(seq)
                },
            )
        }
    }
    // 초대도 탭 막대까지 덮고, 뒤로 가면 채팅이다.
    if (inviting && contactsUi != null) {
        FullScreen {
            BackHandler { inviting = false }
            PeerPage(stringResource(Res.string.invite_link_title), { inviting = false }) { InviteLinksPage(contactsUi) }
        }
    }
    } }
    // 피클 프로필과 시트는 탭 막대까지 덮는다.
    if (profile) CompositionLocalProvider(LocalSayInChat provides askInChat, LocalTaskNav provides taskNav) {
        PickleProfile(pickleName ?: appName(), onBack = { profile = false }, onSpeak = {
            profile = false
            onSend(it)
        })
    }
    if (taskOpen) {
        BackHandler(enabled = viewer == null) { closeTask() }
        OverlayScreen { CompositionLocalProvider(LocalSayInChat provides { closeTask(); askInChat(it) }) {
            TaskDetailScreen(taskId, taskCardId, taskTitle, state.cards, closeTask, onResult = { card ->
                closeTask()
                window.onClose()
                resultFocus = RESULT_TARGET + card
                tab = AppTab.Chat
            }, onOpenFile = archiveActions.onOpen, onViewBrowser = cards.takeover.onView.takeIf { cards.takeover.canOpen })
        } }
    }
    if (viewer != null) {
        if (viewer is ViewerState.Outside) {
            OutsideArtifact(viewer.artifact, archiveActions) { seq ->
                archiveActions.onCloseViewer()
                window.onOpen(seq)
                tab = AppTab.Chat
            }
        } else {
            Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.statusBars)) { ArtifactSheet(viewer, archiveActions) }
        }
    }
    // 키 설정은 탭 막대까지 덮는다. 다시 로그인은 로그아웃해 로그인 화면으로 간다.
    val vault = cards.vault
    if (vault != null && setupOpen) {
        KeySetupScreen(vault, onSignInAgain = {
            leaving = true
            val seen = myPage
            if (tab == AppTab.My && seen != null) vault.rememberPlace(seen)
            onSignOut()
        })
    }
}

@Composable
internal fun FullScreen(content: @Composable () -> Unit) {
    Box(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            // 아래의 화면이 눌리지 않게 먹는다.
            .pointerInput(Unit) { detectTapGestures { } }
            .windowInsetsPadding(WindowInsets.statusBars)
            .navigationBarsPadding()
            .imePadding(),
    ) { content() }
}

@Composable
private fun TabBar(order: List<AppTab>, selected: AppTab, onSelect: (AppTab) -> Unit) {
    val tabs = order.map { BottomTab(stringResource(it.label), it.icon) }
    BottomTabs(tabs, order.indexOf(selected), { onSelect(order[it]) })
}

@Composable
private fun ChatBubbleExtras(item: ChatItem, onOpenErrand: (String) -> Unit) {
    val contacts = LocalContacts.current
    if (item.offersInvite && contacts != null) {
        InviteLinkButton(contacts, Modifier.widthIn(max = PickleTheme.sizes.bubbleMaxWidth), asLink = true)
    }
    item.errandId?.let { id -> PickleButton(stringResource(Res.string.errand_view), { onOpenErrand(id) }, kind = ButtonKind.Text) }
    BubbleExtras(item)
    // 오늘의 한도 안내에만 「티켓 사용」을 둔다.
    val usage = LocalUsage.current
    val now = usage?.state
    if (now != null && now.exhausted && now.tickets > 0 && item.usageLimitResetAt == now.resetAt) UseTicketButton(usage)
}

/** 엔진의 상태를 [ChatHomeScreen] 에 잇는다. */
@Composable
fun HomeScreen(pickleName: String?, chat: app.pickleclone.protocol.ChatEngine, attachments: AttachmentUi, archive: ArchiveEngine, bundles: app.pickleclone.protocol.BundleStore, chatRequests: Int = 0, loadDevices: suspend () -> List<app.pickleclone.protocol.LoggedInDevice>?, focusCardId: String? = null, onCardFocused: () -> Unit = {}, notifications: NotificationSetting = NotificationSetting(), permission: PermissionUi = PermissionUi(), vault: Vault? = null, takeovers: app.pickleclone.live.Takeovers, peer: PeerCardActions = PeerCardActions(), onSignOut: () -> Unit) {
    val state by chat.state.collectAsState()
    val list by archive.state.collectAsState()
    val viewer by archive.viewer.collectAsState()
    val takeoverAnswers by takeovers.answers.collectAsState()
    val openTakeover by takeovers.open.collectAsState()
    // 화면에서 뒤로 나와도 카드가 남은 시간을 보인다.
    val countdowns = openTakeover?.let { open -> open.engine.state.collectAsState().value.countdown?.let { mapOf(open.requestId to it) } }.orEmpty()
    val reopenText = stringResource(Res.string.takeover_reopen_message)
    val sending = rememberCoroutineScope()
    val takeoverActions = TakeoverCardActions(
        takeovers.canOpen, takeovers::show, takeovers::answer, takeoverAnswers, countdowns,
        pickleName = pickleName ?: appName(),
        onReopen = { chat.send(reopenText) },
        onView = takeovers::view,
    )
    val transferSignals = remember(chat) {
        merge(
            chat.transferChanged.map { TransferSignal.Changed(it) },
            // 처음 값 뒤에 붙을 때마다 하나.
            chat.state.map { it.helloCount }.distinctUntilChanged().drop(1).map { TransferSignal.Reconnected },
        )
    }
    // 검색 API 가 없는 옛 서버(404)에서는 돋보기와 검색 카드의 단추를 두지 않는다.
    var searchServed by rememberSaveable { mutableStateOf(false) }
    androidx.compose.runtime.LaunchedEffect(chat, state.helloCount) {
        when (val r = chat.searchDays(currentMonth())) {
            is ApiResult.Ok -> searchServed = true
            is ApiResult.Failure -> if (r.status == 404) searchServed = false
            is ApiResult.NetworkError -> Unit
        }
    }
    val archiveActions = rememberArchiveActions(archive).confirmingRisky()
    androidx.compose.runtime.LaunchedEffect(chat, archiveActions) { chat.deletedArtifacts.collect { archiveActions.onForgetExports() } }
    val windowActions = remember(chat) { ChatWindowActions(chat::openWindow, chat::loadWindowOlder, chat::loadWindowNewer, chat::closeWindow) }
    val dictation = LocalDictation.current
    var rewinding by rememberSaveable { mutableStateOf<String?>(null) }
    val bubbleActions = BubbleActions(
        state.replying, chat::reply, chat::cancelReply, { rewinding = it }, windowActions.onOpen,
        onReact = { id, emoji, on -> chat.react(id, emoji, on) is ApiResult.Ok }, pickleName = pickleName,
    )
    androidx.compose.runtime.LaunchedEffect(chatRequests) { if (chatRequests > 0) rewinding = null }
    rewinding?.let { id -> RewindDialog(id, chat::rewind) { rewinding = null } }
    CompositionLocalProvider(LocalTransferSignals provides transferSignals, LocalAttachments provides attachments, LocalBubbleActions provides bubbleActions) {
        ChatHomeScreen(pickleName, state, onSend = askingNotificationOnFirstSend { text ->
            val files = attachments.tray.take()
            val spans = dictation?.marks?.spansForSending(text).orEmpty()
            // 인증번호 카드가 열려 있으면 채팅에 적은 번호는 그 입력에만 쓴다(명세 21 §16.9). 못 맡기면 가린 글만 보낸다.
            val card = openCodeCard(state.cards).takeIf { files.isEmpty() }
            val code = card?.let { typedLoginCode(text) }
            if (vault != null && card != null && code != null) {
                sending.launch { if (vault.handOver(card.requestId, card.site, code.code, typedInChat = true) != null) chat.send(code.masked) }
            } else {
                chat.send(text, files, spans)
            }
        }, onChoose = chat::choose, onSignOut = onSignOut, onRetry = chat::retry, rejections = remember(chat) { SendRejections(chat::discard, chat::rejectionSeen) }, memory = chat.memory, archive = list, viewer = viewer, archiveActions = archiveActions, cards = rememberCardsUi(state, bundles).copy(onAnswerPermission = chat::answerPermission, vault = vault, takeover = takeoverActions, peer = peer), chatRequests = chatRequests, loadDevices = loadDevices, focusCardId = focusCardId, onCardFocused = onCardFocused, notifications = notifications, permission = permission, onLoadOlder = chat::loadOlder, find = chat.takeIf { searchServed }, window = windowActions)
    }
}

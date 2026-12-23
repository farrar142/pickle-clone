package kr.co.sandcorp.pickle.ui

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.unit.Density
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.activity.compose.BackHandler
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import kr.co.sandcorp.pickle.ui.call.CollapsedCallCard
import kr.co.sandcorp.pickle.ui.call.LocalCall
import kr.co.sandcorp.pickle.ui.call.rememberCallsEnabled
import kr.co.sandcorp.pickle.ui.call.rememberStartCall
import kr.co.sandcorp.pickle.ui.peer.ContactsTab
import kr.co.sandcorp.pickle.ui.peer.PeerCardActions
import kr.co.sandcorp.pickle.ui.peer.InviteLinkButton
import kr.co.sandcorp.pickle.ui.peer.LeaveGuard
import kr.co.sandcorp.pickle.ui.peer.LocalContacts
import kr.co.sandcorp.pickle.ui.peer.LocalLeaveGuard
import kr.co.sandcorp.pickle.ui.proactive.BubbleExtras
import kr.co.sandcorp.pickle.ui.proactive.ExploreTab
import kr.co.sandcorp.pickle.ui.proactive.LocalProactive
import kr.co.sandcorp.pickle.ui.proactive.PickleProfile
import kr.co.sandcorp.pickle.vault.Vault
import kr.co.sandcorp.pickle.vault.containsCardNumber
import kr.co.sandcorp.pickle.designsystem.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleIcons
import kr.co.sandcorp.pickle.designsystem.MarkdownText
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.protocol.ArchiveEngine
import kr.co.sandcorp.pickle.protocol.ArchiveState
import kr.co.sandcorp.pickle.protocol.ViewerState
import kr.co.sandcorp.pickle.protocol.ChatItem
import kr.co.sandcorp.pickle.protocol.ChatState
import kr.co.sandcorp.pickle.interpreter.Bundle
import kr.co.sandcorp.pickle.interpreter.BundleAction
import kr.co.sandcorp.pickle.interpreter.BundleView
import kr.co.sandcorp.pickle.interpreter.FileBadge
import kr.co.sandcorp.pickle.interpreter.formatBytes
import kr.co.sandcorp.pickle.interpreter.toValue
import kr.co.sandcorp.pickle.protocol.ConnectionState
import kr.co.sandcorp.pickle.ui.live.TakeoverCardActions

private enum class MainTab(val icon: PickleIcons.Tab, val label: Int) {
    Chat(PickleIcons.Tab.Chat, R.string.tab_chat),
    Explore(PickleIcons.Tab.Explore, R.string.tab_explore),
    Contacts(PickleIcons.Tab.Contacts, R.string.tab_contacts),
    Archive(PickleIcons.Tab.Archive, R.string.tab_archive),
    My(PickleIcons.Tab.My, R.string.tab_my),
}

/** 채팅 탭과 아래 5개 탭 막대. 둘러보기·연락처는 빈 화면이다. */
@Composable
fun ChatHomeScreen(
    pickleName: String?,
    state: ChatState,
    onSend: (String) -> Unit,
    onChoose: (messageId: String, choiceId: String) -> Unit,
    onSignOut: () -> Unit,
    onRetry: (clientId: String) -> Unit = {},
    archive: ArchiveState = ArchiveState(loaded = true),
    viewer: ViewerState? = null,
    archiveActions: ArchiveActions = ArchiveActions(),
    cards: CardsUi = CardsUi(),
    /** 커질 때마다 채팅 탭으로 돌아간다(알림에서 들어올 때). */
    chatRequests: Int = 0,
    /** 로그인된 기기 목록. 못 받으면 null. */
    loadDevices: suspend () -> List<kr.co.sandcorp.pickle.protocol.LoggedInDevice>? = { emptyList() },
    /** 채팅에서 가야 할 카드(허락 알림). 옮긴 뒤 [onCardFocused] 를 부른다. */
    focusCardId: String? = null,
    onCardFocused: () -> Unit = {},
    notifications: NotificationSetting = NotificationSetting(),
    permission: PermissionUi = PermissionUi(),
    /** 가장 오래된 말풍선 앞의 대화를 불러온다. */
    onLoadOlder: () -> Unit = {},
) {
    var tab by rememberSaveable { mutableStateOf(MainTab.Chat) }
    // 입력창 초안은 탭을 오가도 남는다.
    var draft by rememberSaveable { mutableStateOf("") }
    // 저장할 것이 남은 화면이 있으면 탭을 옮기기 전에 묻는다.
    val leaveGuard = remember { LeaveGuard() }
    val example = stringResource(R.string.permission_talk_example)
    androidx.compose.runtime.LaunchedEffect(chatRequests) {
        if (chatRequests > 0) leaveGuard.tryLeave { tab = MainTab.Chat }
        if (chatRequests > 0 && focusCardId != null) archiveActions.onCloseViewer()
    }
    // 추가 링크로 들어오면 연락처 탭이 「추가 확인」을 띄운다.
    val pendingContact = LocalContacts.current?.pendingContact?.collectAsState()?.value
    androidx.compose.runtime.LaunchedEffect(pendingContact) {
        if (pendingContact != null) {
            if (tab != MainTab.Contacts) leaveGuard.tryLeave { tab = MainTab.Contacts }
            archiveActions.onCloseViewer()
        }
    }
    // 시작 탭이 아니면 뒤로 가기는 채팅 탭으로(앱을 닫지 않는다).
    BackHandler(enabled = tab != MainTab.Chat && viewer == null) { leaveGuard.tryLeave { tab = MainTab.Chat } }
    // md 시트가 열려 있으면 뒤로 가기는 시트만 닫는다.
    BackHandler(enabled = viewer != null) { archiveActions.onCloseViewer() }
    // 아래 탭을 바꾸면 통화가 끝난다(명세 07 §12). 통화는 채팅 탭에서만 건다.
    val call = LocalCall.current
    androidx.compose.runtime.LaunchedEffect(tab) { if (tab != MainTab.Chat) call?.calls?.end() }
    val callsEnabled = rememberCallsEnabled(state.connection == ConnectionState.Online)
    val ready = LocalProactive.current.ready
    var profile by rememberSaveable { mutableStateOf(false) }
    androidx.compose.runtime.LaunchedEffect(chatRequests) { if (chatRequests > 0) profile = false }
    val keyboardOpen = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    Column(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .windowInsetsPadding(WindowInsets.statusBars)
            .imePadding(),
    ) {
        Box(Modifier.weight(1f)) {
            when (tab) {
                MainTab.Chat -> ChatTab(pickleName, state, draft, { draft = it }, onSend, onChoose, onRetry, cards.copy(onOpenArtifact = archiveActions.onOpen), focusCardId, onCardFocused, onLoadOlder, onProfile = if (ready.schedules) ({ profile = true }) else null, callsEnabled = callsEnabled)
                MainTab.Archive -> ArchiveTab(archive, archiveActions)
                MainTab.Explore -> if (ready.explore) ExploreTab(tab.label, pickleName ?: stringResource(R.string.app_name), onOpenChat = { tab = MainTab.Chat }) else EmptyState(tab.label, R.string.empty_explore)
                MainTab.Contacts -> CompositionLocalProvider(LocalLeaveGuard provides leaveGuard) { ContactsTab(tab.label) }
                MainTab.My -> MyTab(onSignOut, loadDevices, notifications, pickleName ?: stringResource(R.string.app_name), permission, vault = cards.vault, onTalk = {
                    if (draft.isBlank()) draft = example
                    tab = MainTab.Chat
                })
            }
        }
        if (!keyboardOpen) TabBar(tab) { next -> leaveGuard.tryLeave { tab = next } }
    }
    // 피클 프로필과 시트는 탭 막대까지 덮는다.
    if (profile) PickleProfile(pickleName ?: stringResource(R.string.app_name), onBack = { profile = false })
    if (viewer != null) {
        Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.statusBars)) { ArtifactSheet(viewer, archiveActions) }
    }
    // 키 설정은 탭 막대까지 덮는다. 다시 로그인은 로그아웃해 로그인 화면으로 간다.
    val vault = cards.vault
    if (vault != null && vault.setupOpen.collectAsState().value) KeySetupScreen(vault, onSignOut)
}

@Composable
private fun TabBar(selected: MainTab, onSelect: (MainTab) -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface)
            .navigationBarsPadding()
            .height(PickleTheme.sizes.tabBarHeight),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        for (t in MainTab.entries) {
            val on = t == selected
            val label = stringResource(t.label)
            Column(
                Modifier
                    .weight(1f)
                    .heightIn(min = PickleTheme.sizes.touchTarget)
                    .clickable(role = Role.Tab) { onSelect(t) },
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                Icon(
                    painterResource(if (on) t.icon.filled else t.icon.outlined),
                    contentDescription = null,
                    modifier = Modifier.size(PickleTheme.sizes.icon),
                    tint = if (on) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                )
                val density = LocalDensity.current
                val maxScale = PickleTheme.sizes.tabLabelMaxFontScale
                CompositionLocalProvider(LocalDensity provides Density(density.density, minOf(density.fontScale, maxScale))) {
                    Text(
                        label,
                        style = MaterialTheme.typography.labelSmall,
                        color = if (on) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

@Composable
internal fun EmptyState(title: Int, text: Int) {
    Column(Modifier.fillMaxSize()) {
        TabTitle(title)
        Box(Modifier.weight(1f).fillMaxWidth()) { EmptyState(text) }
    }
}

@Composable
private fun EmptyState(text: Int) {
    Box(Modifier.fillMaxSize(), Alignment.Center) {
        Text(stringResource(text), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
    }
}

@Composable
internal fun TabTitle(title: Int) {
    Text(
        stringResource(title),
        style = MaterialTheme.typography.titleLarge,
        color = MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
    )
}

@Composable
private fun ArchiveTab(archive: ArchiveState, actions: ArchiveActions) {
    var sub by rememberSaveable { mutableStateOf(0) }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xxl)) {
            listOf(R.string.archive_artifacts, R.string.archive_media).forEachIndexed { i, label ->
                Text(
                    stringResource(label),
                    modifier = Modifier
                        .heightIn(min = PickleTheme.sizes.touchTarget)
                        .clickable(role = Role.Tab) { sub = i }
                        .padding(vertical = PickleTheme.spacing.md),
                    style = MaterialTheme.typography.titleSmall,
                    color = if (sub == i) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Box(Modifier.weight(1f)) {
            if (sub == 0) ArtifactList(archive, actions) else EmptyState(R.string.archive_empty_media)
        }
    }
}

@Composable
private fun ChatTab(pickleName: String?, state: ChatState, draft: String, onDraft: (String) -> Unit, onSend: (String) -> Unit, onChoose: (String, String) -> Unit, onRetry: (String) -> Unit, cards: CardsUi, focusCardId: String?, onCardFocused: () -> Unit, onLoadOlder: () -> Unit, onProfile: (() -> Unit)?, callsEnabled: Boolean) {
    val startCall = rememberStartCall()
    val focus = LocalFocusManager.current
    val name = pickleName ?: stringResource(R.string.app_name)
    Column(Modifier.fillMaxSize()) {
        ChatHeader(pickleName, state, onProfile)
        CollapsedCallCard()
        // 입력 카드가 열려 있는 동안 채팅은 캡처되지 않는다(명세 03 §2).
        if (cards.vault != null && hasOpenInputCard(state)) SecureScreen()
        ChatList(state, cards, onChoose, onRetry, focusCardId, onCardFocused, onLoadOlder, Modifier.weight(1f).fillMaxWidth())
        var cardInChat by remember { mutableStateOf(false) }
        if (cardInChat) {
            Text(
                stringResource(R.string.vault_card_in_chat),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal),
            )
        }
        val onCall: (() -> Unit)? = if (callsEnabled && startCall != null) {
            {
                focus.clearFocus()
                startCall(name)
            }
        } else {
            null
        }
        InputBar(draft, { cardInChat = false; onDraft(it) }, onCall) {
            // 카드 번호는 보내지 않고 초안에 남긴다(명세 03 §6).
            if (containsCardNumber(it)) {
                cardInChat = true
                false
            } else {
                onSend(it)
                true
            }
        }
    }
}

/** 상단: 가운데 아바타·이름·상태 줄. 메뉴·초대는 첫 조각에 기능이 없어 두지 않는다. */
@Composable
private fun ChatHeader(pickleName: String?, state: ChatState, onProfile: (() -> Unit)?) {
    // 상태 줄: 서버가 알려 준 것이 우선이고, 끊겼으면 연결하는 중임을 알린다.
    val line = state.status ?: if (state.connection == ConnectionState.Online || (!state.loaded && state.connection != ConnectionState.Offline)) null else stringResource(R.string.chat_offline)
    val name = pickleName ?: stringResource(R.string.app_name)
    Box(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.sm, vertical = PickleTheme.spacing.sm)) {
        val open = if (onProfile != null) Modifier.clickable(role = Role.Button, onClick = onProfile) else Modifier
        Column(Modifier.align(Alignment.Center).then(open), horizontalAlignment = Alignment.CenterHorizontally) {
            Box(Modifier.size(PickleTheme.sizes.avatar).background(MaterialTheme.colorScheme.primaryContainer, PickleTheme.shapes.pill), Alignment.Center) {
                Text(name.take(1), style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onPrimaryContainer)
            }
            Text(name, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
            if (line != null) Text(line, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
        }
    }
}

@Composable
internal fun MessageRow(item: ChatItem, state: ChatState, cards: CardsUi, onChoose: (String, String) -> Unit, onRetry: (String) -> Unit) {
    val mine = item.role == "user"
    when (item.kind) {
        "card" -> { CardRow(item, state, cards); return }
        "file" -> { FileRow(item, cards.onOpenArtifact); return }
    }
    val choice = item.choice
    if (choice != null) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Start) {
            ChoiceCardView(choice, onPick = { id -> item.messageId?.let { onChoose(it, id) } })
        }
        return
    }
    // 글이 없는 말풍선(모르는 종류의 이벤트)은 빈 말풍선 대신 그리지 않는다.
    if (item.text.isNullOrBlank()) return
    Column(Modifier.fillMaxWidth(), horizontalAlignment = if (mine) Alignment.End else Alignment.Start) {
        val bg = if (mine) PickleTheme.colors.bubbleMine else PickleTheme.colors.bubbleAgent
        val fg = if (mine) PickleTheme.colors.onBubbleMine else PickleTheme.colors.onBubbleAgent
        val bubble = Modifier
            .widthIn(max = PickleTheme.sizes.bubbleMaxWidth)
            .let { if (item.pending) it.alpha(PickleTheme.alpha.pending) else it }
            .background(bg, if (mine) PickleTheme.shapes.bubbleMine else PickleTheme.shapes.bubbleAgent)
            .padding(horizontal = PickleTheme.spacing.lg, vertical = PickleTheme.spacing.md)
        if (mine || item.external) Text(item.text.orEmpty(), modifier = bubble, style = MaterialTheme.typography.bodyMedium, color = fg)
        else MarkdownText(item.text.orEmpty(), color = fg, modifier = bubble)
        val contacts = LocalContacts.current
        if (item.offersInvite && contacts != null) {
            InviteLinkButton(contacts, Modifier.widthIn(max = PickleTheme.sizes.bubbleMaxWidth).padding(top = PickleTheme.spacing.sm))
        }
        BubbleExtras(item)
        if (item.pending) Text(stringResource(R.string.chat_pending), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (item.failed) {
            Text(
                stringResource(R.string.chat_failed),
                modifier = Modifier.clickable(role = Role.Button) { item.clientId?.let(onRetry) },
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.error,
            )
        }
    }
}

@Composable
private fun ChoiceCardView(choice: kr.co.sandcorp.pickle.protocol.ChoiceCard, onPick: (String) -> Unit) {
    Column(
        Modifier
            .widthIn(max = PickleTheme.sizes.bubbleMaxWidth)
            .background(MaterialTheme.colorScheme.surfaceVariant, PickleTheme.shapes.card)
            .padding(PickleTheme.spacing.cardPadding),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
    ) {
        Text(choice.text, style = MaterialTheme.typography.bodyMedium)
        for ((index, o) in choice.options.withIndex()) {
            val picked = choice.selected == o.id
            val answered = choice.selected != null
            Column(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = PickleTheme.sizes.touchTarget)
                    .border(
                        PickleTheme.sizes.divider,
                        if (picked) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                        PickleTheme.shapes.card,
                    )
                    .clickable(enabled = !answered, role = Role.Button) { onPick(o.id) }
                    .padding(PickleTheme.spacing.md),
            ) {
                val label = "${index + 1}. ${o.title}" + if (o.description.isNotEmpty()) ": ${o.description}" else ""
                Text(
                    if (picked) stringResource(R.string.choice_picked, label) else label,
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (picked) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                )
            }
        }
    }
}

@Composable
private fun InputBar(text: String, onText: (String) -> Unit, onCall: (() -> Unit)?, onSend: (String) -> Boolean) {
    val hint = stringResource(R.string.chat_input_hint)
    // 입력창이 비어 있고 통화가 켜져 있으면 보내기 자리가 통화 버튼이다.
    val call = onCall?.takeIf { text.isBlank() }
    val enabled = call != null || text.isNotBlank()
    val label = stringResource(if (call != null) R.string.call_start else R.string.chat_send)
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
    ) {
        Box(
            Modifier
                .weight(1f)
                .heightIn(min = PickleTheme.sizes.inputBarHeight)
                .background(MaterialTheme.colorScheme.surfaceVariant, PickleTheme.shapes.pill)
                .padding(horizontal = PickleTheme.spacing.lg),
            contentAlignment = Alignment.CenterStart,
        ) {
            if (text.isEmpty()) Text(hint, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            BasicTextField(
                value = text,
                onValueChange = onText,
                modifier = Modifier.fillMaxWidth().semantics { contentDescription = hint },
                textStyle = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface),
                cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                maxLines = 4,
            )
        }
        Box(
            Modifier
                .size(PickleTheme.sizes.touchTarget)
                .alpha(if (enabled) 1f else PickleTheme.alpha.disabled)
                .background(MaterialTheme.colorScheme.primary, PickleTheme.shapes.pill)
                .clickable(enabled = enabled, role = Role.Button) {
                    if (call != null) call() else if (onSend(text)) onText("")
                }
                .semantics { contentDescription = label },
            contentAlignment = Alignment.Center,
        ) {
            Icon(painterResource(if (call != null) PickleIcons.Call else PickleIcons.Send), contentDescription = null, modifier = Modifier.size(PickleTheme.sizes.icon), tint = MaterialTheme.colorScheme.onPrimary)
        }
    }
}

@Composable
fun ChatScreen(pickleName: String?, chat: kr.co.sandcorp.pickle.protocol.ChatEngine, archive: ArchiveEngine, bundles: kr.co.sandcorp.pickle.protocol.BundleStore, chatRequests: Int = 0, loadDevices: suspend () -> List<kr.co.sandcorp.pickle.protocol.LoggedInDevice>?, focusCardId: String? = null, onCardFocused: () -> Unit = {}, notifications: NotificationSetting = NotificationSetting(), permission: PermissionUi = PermissionUi(), vault: Vault? = null, takeovers: kr.co.sandcorp.pickle.live.Takeovers, peer: PeerCardActions = PeerCardActions(), onSignOut: () -> Unit) {
    val state by chat.state.collectAsState()
    val list by archive.state.collectAsState()
    val viewer by archive.viewer.collectAsState()
    val takeoverAnswers by takeovers.answers.collectAsState()
    val openTakeover by takeovers.open.collectAsState()
    // 화면에서 뒤로 나와도 카드가 남은 시간을 보인다.
    val countdowns = openTakeover?.let { open -> open.engine.state.collectAsState().value.countdown?.let { mapOf(open.requestId to it) } }.orEmpty()
    val takeoverActions = TakeoverCardActions(takeovers.canOpen, takeovers::show, takeovers::answer, takeoverAnswers, countdowns)
    ChatHomeScreen(pickleName, state, onSend = askingNotificationOnFirstSend(chat::send), onChoose = chat::choose, onSignOut = onSignOut, onRetry = chat::retry, archive = list, viewer = viewer, archiveActions = rememberArchiveActions(archive), cards = rememberCardsUi(state, bundles).copy(onAnswerPermission = chat::answerPermission, vault = vault, takeover = takeoverActions, peer = peer), chatRequests = chatRequests, loadDevices = loadDevices, focusCardId = focusCardId, onCardFocused = onCardFocused, notifications = notifications, permission = permission, onLoadOlder = chat::loadOlder)
}

private fun hasOpenInputCard(state: ChatState): Boolean = state.items.any { it.isInputCard && it.isOpenCard(state) }

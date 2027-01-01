package app.pickleclone.ui.peer

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.runtime.rememberCoroutineScope
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ResultKind
import app.pickleclone.designsystem.ResultLine
import app.pickleclone.ui.resources.contact_unlinked
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.PhonebookAsk
import app.pickleclone.ui.call.VerifyHint
import kotlinx.coroutines.launch
import app.pickleclone.ui.resources.contact_pickle_badge
import app.pickleclone.ui.resources.error_save_failed
import app.pickleclone.ui.resources.phonebook_ask_other
import app.pickleclone.ui.resources.phonebook_ask_again
import app.pickleclone.ui.resources.phonebook_link
import app.pickleclone.ui.resources.phonebook_no
import app.pickleclone.ui.AppScreen
import app.pickleclone.ui.NotYet
import app.pickleclone.ui.resources.not_yet_ios
import app.pickleclone.ui.LocalNotYet
import app.pickleclone.ui.BackHandler
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import app.pickleclone.designsystem.AddButton
import app.pickleclone.designsystem.Chevron
import app.pickleclone.designsystem.InitialAvatar
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.protocol.PhonebookEntry
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.Contacts
import app.pickleclone.ui.EmptyState
import app.pickleclone.ui.TabTitle
import app.pickleclone.ui.call.rememberPhoneList
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.friend_birthdays
import app.pickleclone.ui.resources.friend_not
import app.pickleclone.ui.resources.friend_suggestions
import app.pickleclone.ui.resources.friend_waiting_short
import app.pickleclone.protocol.Contact
import app.pickleclone.ui.resources.contact_add
import app.pickleclone.ui.resources.contact_confirm
import app.pickleclone.ui.resources.contacts_add
import app.pickleclone.protocol.FriendRequest
import app.pickleclone.ui.resources.friend_accept
import app.pickleclone.ui.resources.friend_decline
import app.pickleclone.ui.resources.friend_request_line
import app.pickleclone.ui.resources.contacts_empty
import app.pickleclone.ui.resources.contacts_failed
import app.pickleclone.ui.resources.contacts_ticket_progress
import app.pickleclone.ui.resources.contacts_ticket_reward
import app.pickleclone.ui.LocalUsage
import app.pickleclone.protocol.UsageState
import app.pickleclone.ui.resources.group_create
import app.pickleclone.ui.resources.group_edit
import app.pickleclone.ui.resources.empty_contacts
import app.pickleclone.ui.resources.invite_link_title
import app.pickleclone.ui.resources.peer_inbox
import app.pickleclone.ui.resources.phonebook_add
import app.pickleclone.ui.resources.phonebook_edit
import app.pickleclone.ui.resources.phonebook_numbers
import app.pickleclone.ui.resources.phonebook_title
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

private const val ADD = "add"
private const val INBOX = "inbox"
private const val INVITE = "invite"
private const val BIRTHDAYS = "birthdays"
private const val CONFIRM = "confirm:"
private const val DETAIL = "detail:"
private const val ERRAND = "errand:"
private const val GROUP_NEW = "group"
private const val GROUP = "group:"
private const val PHONEBOOK = "phonebook"
private const val NUMBER_NEW = "number"
private const val NUMBER = "number:"
private const val NUMBER_EDIT = "number-edit:"

/** 연락처 탭(명세 05 §10). 서버에 연락처 주소가 아직 없으면 「준비 중이에요」. */
@Composable
fun ContactsTab(
    title: StringResource,
    /** 화면 카드에서 왔으면 그곳을 연다. 연 뒤 [onStarted] 를 부른다. */
    start: AppScreen? = null,
    /** [start] 가 연락처 상세일 때의 그 연락처. */
    startContact: String? = null,
    onStarted: () -> Unit = {},
    /** 화면 카드에서 왔으면 처음 연 화면의 뒤로 가기가 이것이다. */
    onExit: (() -> Unit)? = null,
) {
    val ui = LocalContacts.current ?: return EmptyState(title, if (NotYet.Contacts in LocalNotYet.current) Res.string.not_yet_ios else Res.string.empty_contacts)
    val screens = LocalPeerTalkScreens.current
    val guard = LocalLeaveGuard.current
    var stack by rememberSaveable { mutableStateOf(ArrayList<String>()) }
    // 끊은 뒤 목록에서 알린다.
    var unlinked by rememberSaveable { mutableStateOf(false) }
    var entry by rememberSaveable { mutableStateOf<String?>(null) }
    val push = { page: String ->
        unlinked = false
        stack = ArrayList(stack + page)
    }
    val pop = { stack = ArrayList(stack.dropLast(1)) }
    val back = { if (onExit != null && stack.size == 1 && stack[0] == entry) onExit() else pop() }
    LaunchedEffect(stack.isEmpty()) { if (stack.isEmpty() && start == null) entry = null }
    val pending by ui.pendingContact.collectAsState()
    LaunchedEffect(pending) {
        pending?.let {
            guard.tryLeave { stack = if (it.isEmpty()) arrayListOf() else arrayListOf(CONFIRM + it) }
            ui.onContactLinkShown()
        }
    }
    // 연락처·추가·초대 화면에 머무는 동안 권한이 켜지면 한 번 불러온다.
    val phonebook = ui.phonebook
    val numbers = phonebook?.let { rememberPhonebook(it) }
    var editing by remember { mutableStateOf<PhonebookEntry?>(null) }
    LaunchedEffect(start) {
        if (start == null) return@LaunchedEffect
        stack = when (start) {
            AppScreen.ContactAdd -> arrayListOf(ADD)
            AppScreen.Invite -> arrayListOf(INVITE)
            AppScreen.Contact -> startContact?.let { arrayListOf(DETAIL + it) } ?: arrayListOf()
            else -> arrayListOf()
        }
        entry = stack.lastOrNull()
        onStarted()
    }
    val page = stack.lastOrNull()
    BackHandler(enabled = page != null) { guard.tryLeave(back) }
    when {
        page == null -> ContactList(
            ui,
            title,
            unlinked,
            onAdd = { push(ADD) },
            onInbox = screens.inbox?.let { { push(INBOX) } },
            onContact = { push(DETAIL + it) },
            numbers = numbers?.value?.items.orEmpty(),
            onNumber = { push(NUMBER + it) },
            onGroup = { push(if (it == null) GROUP_NEW else GROUP + it) },
            onBirthdays = { push(BIRTHDAYS) },
            onErrand = screens.errand?.let { { id: String -> push(ERRAND + id) } },
        )
        page == BIRTHDAYS -> PeerPage(stringResource(Res.string.friend_birthdays), back) { BirthdaysPage(ui) { push(DETAIL + it) } }
        page == GROUP_NEW -> PeerPage(stringResource(Res.string.group_create), back) { GroupPage(ui, null, pop) }
        page.startsWith(GROUP) -> PeerPage(stringResource(Res.string.group_edit), back) { GroupPage(ui, page.removePrefix(GROUP), pop) }
        page == ADD -> PeerPage(stringResource(Res.string.contact_add), back) {
            val served = numbers?.value != null
            AddContact(
                ui,
                onInvite = { push(INVITE) },
                onPhonebook = if (served) ({ push(PHONEBOOK) }) else null,
                onNumber = if (served) ({ push(NUMBER_NEW) }) else null,
            ) { push(CONFIRM + it) }
        }
        page == PHONEBOOK -> PeerPage(stringResource(Res.string.phonebook_title), back) { if (phonebook != null && numbers != null) PhonebookPage(phonebook, numbers) }
        page == NUMBER_NEW -> PeerPage(stringResource(Res.string.phonebook_add), back) {
            if (phonebook != null) PhonebookForm(phonebook, null) { numbers?.reload?.invoke(); stack = ArrayList() }
        }
        page.startsWith(NUMBER) -> PeerPage(stringResource(Res.string.phonebook_numbers), back) {
            if (phonebook != null) PhonebookPerson(
                phonebook,
                page.removePrefix(NUMBER),
                onEdit = { editing = it; push(NUMBER_EDIT + it.id) },
                onDeleted = { numbers?.reload?.invoke(); pop() },
            )
        }
        page.startsWith(NUMBER_EDIT) -> PeerPage(stringResource(Res.string.phonebook_edit), back) {
            val entry = editing?.takeIf { it.id == page.removePrefix(NUMBER_EDIT) }
            if (phonebook != null && entry != null) PhonebookForm(phonebook, entry) { numbers?.reload?.invoke(); pop() }
        }
        page == INVITE -> PeerPage(stringResource(Res.string.invite_link_title), back) { InviteLinksPage(ui) }
        page.startsWith(CONFIRM) -> PeerPage(stringResource(Res.string.contact_confirm), back) {
            ConfirmContact(ui, page.removePrefix(CONFIRM)) { stack = ArrayList() }
        }
        page.startsWith(DETAIL) -> ContactDetail(
            ui,
            page.removePrefix(DETAIL),
            onErrand = screens.errand?.let { { id: String -> guard.tryLeave { push(ERRAND + id) } } },
            onBack = { guard.tryLeave(back) },
            onRemoved = pop,
            onUnlinked = {
                unlinked = true
                pop()
            },
        )
        page == INBOX -> screens.inbox?.invoke(back)
        page.startsWith(ERRAND) -> screens.errand?.invoke(page.removePrefix(ERRAND), back)
    }
}

@Composable
private fun ContactList(
    ui: ContactsUi,
    title: StringResource,
    unlinkedNow: Boolean,
    onAdd: () -> Unit,
    onInbox: (() -> Unit)?,
    onContact: (String) -> Unit,
    numbers: List<PhonebookEntry>,
    onNumber: (String) -> Unit,
    /** null 이면 새로 만든다. */
    onGroup: (String?) -> Unit,
    onBirthdays: () -> Unit,
    onErrand: ((String) -> Unit)?,
) {
    val loader = rememberLoad<Contacts>(Unit) { ui.service.contacts() }
    if (loader.state is Load.Missing) return EmptyState(title, Res.string.empty_contacts)
    // 아직 안 본 것만: 받은 요청과 넣어 두지 않은 전화 기록.
    val seenStore = rememberSeenStore()
    val requests = LocalPeerTalkScreens.current.requests?.let { load -> rememberLoad(Unit) { load() }.value }.orEmpty()
    val calls = rememberPhoneList()?.calls.orEmpty().filter { !it.archived }.map { it.id }
    val unseen = SeenRecords.unseen(seenStore, requests + calls)
    // 옛 서버(404)면 친구 요청 줄이 없다.
    val friends = rememberLoad(Unit) { ui.service.friendRequests() }
    val asking = friends.value.orEmpty()
    var accepted by remember { mutableStateOf(emptyList<Contact>()) }
    // 옛 서버(404)면 둘 다 없다.
    val birthdays = rememberLoad(Unit) { ui.service.birthdays() }.value.orEmpty()
    val suggestions = rememberLoad(Unit) { ui.service.suggestions() }
    // 옛 서버(404)면 줄이 없다.
    val groups = rememberGroups(ui)?.value
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    val usage = LocalUsage.current
    LaunchedEffect(usage, loader.state) { usage?.refresh() }
    val friendCount = usage?.state?.takeIf { it.enabled }?.friends
    val group = groups?.firstOrNull { it.id == selected }
    Column(Modifier.fillMaxSize()) {
        TabTitle(title)
        if (groups != null) GroupBar(groups, group?.id, onSelect = { selected = it }, onEdit = { onGroup(it) }, onCreate = { onGroup(null) })
        LoadContent(loader, Res.string.contacts_failed) { list ->
            val add: @Composable () -> Unit = { AddButton(stringResource(Res.string.contacts_add), onAdd) }
            // 주소록과 이어진 사람은 연락처 한 줄로만 보인다(명세 17 §7).
            val linked = list.contacts.flatMap { it.phonebook?.entryIds.orEmpty() }.toSet()
            val unlinked = numbers.filterNot { it.id in linked }
            val people = if (linked.isEmpty()) list.contacts else list.contacts.sortedBy { it.shownName }
            LazyColumn(Modifier.fillMaxSize()) {
                // 404(옛 서버)가 아닌 실패는 다시 읽게 한다.
                if (friends.state is Load.Failed) item { LoadFailed(stringResource(Res.string.contacts_failed), friends.reload) }
                items(asking, key = { "friend:${it.id}" }) { r ->
                    FriendRequestRow(ui, r) { friend ->
                        if (friend != null) accepted = accepted + friend
                        friends.reload()
                        loader.reload()
                        suggestions.reload()
                    }
                }
                items(accepted, key = { "accepted:${it.id}" }) { NewFriendRow(ui, it, onContact, onErrand) }
                item { VerifyHint() }
                // 친구 3명 티켓(명세 21 §15)의 진행. 받은 뒤에는 없다.
                if (friendCount != null) item {
                    ListRow(stringResource(Res.string.contacts_ticket_progress, friendCount, UsageState.FRIENDS_GOAL), detail = stringResource(Res.string.contacts_ticket_reward))
                }
                if (unlinkedNow) item {
                    ResultLine(ResultKind.Succeeded, stringResource(Res.string.contact_unlinked), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md))
                }
                items(list.asks, key = { "ask:${it.id}" }) { ask -> AskRow(ui, ask, loader.reload) }
                if (onInbox != null) item {
                    ListRow(
                        stringResource(Res.string.peer_inbox),
                        onClick = onInbox,
                        leading = { Icon(painterResource(PickleIcons.Tab.Chat.outlined), null, Modifier.size(PickleTheme.sizes.icon)) },
                        trailing = {
                            if (unseen > 0) Text("$unseen", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Chevron()
                        },
                    )
                }
                if (birthdays.isNotEmpty()) item {
                    ListRow(stringResource(Res.string.friend_birthdays), onClick = onBirthdays, trailing = { Chevron() })
                }
                if (list.contacts.isEmpty() && unlinked.isEmpty() && list.asks.isEmpty() && asking.isEmpty()) item {
                    Text(
                        stringResource(Res.string.contacts_empty),
                        Modifier.fillMaxWidth().padding(
                            start = PickleTheme.spacing.screenHorizontal, end = PickleTheme.spacing.screenHorizontal,
                            top = PickleTheme.spacing.xxxl * 2, bottom = PickleTheme.spacing.xxl,
                        ),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
                // 주소록에서만 온 번호도 같은 목록에 이름 순으로 선다. 그룹에는 들지 않는다.
                val rows: List<Any> = if (group != null) {
                    people.filter { it.id in group.contactIds }
                } else if (unlinked.isEmpty()) {
                    people
                } else {
                    (people + unlinked).sortedBy { if (it is Contact) it.shownName else (it as PhonebookEntry).let { e -> e.alias ?: e.name } }
                }
                items(rows, key = { if (it is Contact) it.id else "number:${(it as PhonebookEntry).id}" }) { row ->
                    if (row is PhonebookEntry) {
                        PhonebookRow(row) { onNumber(row.id) }
                        return@items
                    }
                    val c = row as Contact
                    val level = stringResource(levelLabel(c.level))
                    val state = when (c.friend) {
                        "pending" -> stringResource(Res.string.friend_waiting_short)
                        "none" -> stringResource(Res.string.friend_not)
                        else -> null
                    }
                    ListRow(
                        c.shownName,
                        detail = if (state == null) level else "$level · $state",
                        onClick = { onContact(c.id) },
                        leading = { InitialAvatar(c.shownName, look = c.look) },
                        trailing = {
                            if (c.phonebook != null) Text(stringResource(Res.string.contact_pickle_badge), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                            Chevron()
                        },
                    )
                }
                item { add() }
                if (list.contacts.isEmpty()) item { FriendBenefits() }
                val suggested = suggestions.value.orEmpty()
                if (group == null && suggested.isNotEmpty()) {
                    item { SectionTitle(stringResource(Res.string.friend_suggestions)) }
                    items(suggested, key = { "suggestion:${it.id}" }) { person ->
                        SuggestionRow(ui, person) {
                            suggestions.reload()
                            loader.reload()
                        }
                    }
                }
            }
        }
    }
}

/** 받은 친구 요청(명세 21 §6). 그새 없어진 요청(404)은 다시 읽어 지운다. */
@Composable
private fun FriendRequestRow(ui: ContactsUi, request: FriendRequest, done: (Contact?) -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    fun answer(accept: Boolean) {
        busy = true
        failed = false
        scope.launch {
            val result = ui.service.answerFriendRequest(request.id, accept)
            if (result is ApiResult.Ok) done(result.value) else if (result is ApiResult.Failure && result.status == 404) done(null) else failed = true
            busy = false
        }
    }
    Column(
        Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
    ) {
        Text(stringResource(Res.string.friend_request_line, request.name), style = MaterialTheme.typography.bodyLarge)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
            PickleButton(stringResource(Res.string.friend_accept), { answer(true) }, kind = ButtonKind.Outline, enabled = !busy)
            PickleButton(stringResource(Res.string.friend_decline), { answer(false) }, kind = ButtonKind.Text, enabled = !busy)
        }
        if (failed) ErrorBox(stringResource(Res.string.error_save_failed))
    }
}

/** 자동으로 잇지 않은 사람은 연락처 줄에서 묻는다(명세 17 §5). */
@Composable
private fun AskRow(ui: ContactsUi, ask: PhonebookAsk, reload: () -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    fun answer(accept: Boolean) {
        busy = true
        failed = false
        scope.launch {
            if (ui.service.answerAsk(ask.id, accept) is ApiResult.Ok) reload() else failed = true
            busy = false
        }
    }
    Column(
        Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
    ) {
        val question = if (ask.kind == "other_account") Res.string.phonebook_ask_other else Res.string.phonebook_ask_again
        Text(stringResource(question, ask.name), style = MaterialTheme.typography.bodyLarge)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
            PickleButton(stringResource(Res.string.phonebook_link), { answer(true) }, kind = ButtonKind.Outline, enabled = !busy)
            PickleButton(stringResource(Res.string.phonebook_no), { answer(false) }, kind = ButtonKind.Text, enabled = !busy)
        }
        if (failed) ErrorBox(stringResource(Res.string.error_save_failed))
    }
}

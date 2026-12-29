package app.pickleclone.ui.peer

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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import app.pickleclone.designsystem.AddButton
import app.pickleclone.designsystem.Chevron
import app.pickleclone.designsystem.InitialAvatar
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.Contacts
import app.pickleclone.ui.EmptyState
import app.pickleclone.ui.TabTitle
import app.pickleclone.ui.call.rememberPhoneList
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.contact_add
import app.pickleclone.ui.resources.contact_confirm
import app.pickleclone.ui.resources.contacts_add
import app.pickleclone.ui.resources.contacts_empty
import app.pickleclone.ui.resources.contacts_failed
import app.pickleclone.ui.resources.empty_contacts
import app.pickleclone.ui.resources.invite_link_title
import app.pickleclone.ui.resources.peer_inbox
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

private const val ADD = "add"
private const val INBOX = "inbox"
private const val INVITE = "invite"
private const val CONFIRM = "confirm:"
private const val DETAIL = "detail:"
private const val ERRAND = "errand:"

/** 연락처 탭(명세 05 §10). 서버에 연락처 주소가 아직 없으면 「준비 중이에요」. */
@Composable
fun ContactsTab(
    title: StringResource,
    /** 화면 카드에서 왔으면 그곳을 연다. 연 뒤 [onStarted] 를 부른다. */
    start: AppScreen? = null,
    onStarted: () -> Unit = {},
) {
    val ui = LocalContacts.current ?: return EmptyState(title, if (NotYet.Contacts in LocalNotYet.current) Res.string.not_yet_ios else Res.string.empty_contacts)
    val screens = LocalPeerTalkScreens.current
    val guard = LocalLeaveGuard.current
    var stack by rememberSaveable { mutableStateOf(ArrayList<String>()) }
    val push = { page: String -> stack = ArrayList(stack + page) }
    val pop = { stack = ArrayList(stack.dropLast(1)) }
    val pending by ui.pendingContact.collectAsState()
    LaunchedEffect(pending) {
        pending?.let {
            guard.tryLeave { stack = arrayListOf(CONFIRM + it) }
            ui.onContactLinkShown()
        }
    }
    LaunchedEffect(start) {
        if (start == null) return@LaunchedEffect
        stack = when (start) {
            AppScreen.ContactAdd -> arrayListOf(ADD)
            AppScreen.Invite -> arrayListOf(INVITE)
            else -> arrayListOf()
        }
        onStarted()
    }
    val page = stack.lastOrNull()
    BackHandler(enabled = page != null) { guard.tryLeave(pop) }
    when {
        page == null -> ContactList(
            ui,
            title,
            onAdd = { push(ADD) },
            onInbox = screens.inbox?.let { { push(INBOX) } },
            onContact = { push(DETAIL + it) },
        )
        page == ADD -> PeerPage(stringResource(Res.string.contact_add), pop) { AddContact(ui, onInvite = { push(INVITE) }) { push(CONFIRM + it) } }
        page == INVITE -> PeerPage(stringResource(Res.string.invite_link_title), pop) { InviteLinksPage(ui) }
        page.startsWith(CONFIRM) -> PeerPage(stringResource(Res.string.contact_confirm), pop) {
            ConfirmContact(ui, page.removePrefix(CONFIRM)) { stack = ArrayList() }
        }
        page.startsWith(DETAIL) -> ContactDetail(
            ui,
            page.removePrefix(DETAIL),
            onErrand = screens.errand?.let { { id: String -> guard.tryLeave { push(ERRAND + id) } } },
            onBack = { guard.tryLeave(pop) },
            onRemoved = pop,
        )
        page == INBOX -> screens.inbox?.invoke(pop)
        page.startsWith(ERRAND) -> screens.errand?.invoke(page.removePrefix(ERRAND), pop)
    }
}

@Composable
private fun ContactList(ui: ContactsUi, title: StringResource, onAdd: () -> Unit, onInbox: (() -> Unit)?, onContact: (String) -> Unit) {
    val loader = rememberLoad<Contacts>(Unit) { ui.service.contacts() }
    if (loader.state is Load.Missing) return EmptyState(title, Res.string.empty_contacts)
    // 아직 안 본 것만: 받은 요청과 넣어 두지 않은 전화 기록.
    val seenStore = rememberSeenStore()
    val requests = LocalPeerTalkScreens.current.requests?.let { load -> rememberLoad(Unit) { load() }.value }.orEmpty()
    val calls = rememberPhoneList()?.calls.orEmpty().filter { !it.archived }.map { it.id }
    val unseen = SeenRecords.unseen(seenStore, requests + calls)
    Column(Modifier.fillMaxSize()) {
        TabTitle(title)
        LoadContent(loader, Res.string.contacts_failed) { list ->
            val add: @Composable () -> Unit = { AddButton(stringResource(Res.string.contacts_add), onAdd) }
            LazyColumn(Modifier.fillMaxSize()) {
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
                if (list.contacts.isEmpty()) item {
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
                items(list.contacts, key = { it.id }) { c ->
                    ListRow(
                        c.alias,
                        detail = stringResource(levelLabel(c.level)),
                        onClick = { onContact(c.id) },
                        leading = { InitialAvatar(c.alias) },
                        trailing = { Chevron() },
                    )
                }
                item { add() }
            }
        }
    }
}

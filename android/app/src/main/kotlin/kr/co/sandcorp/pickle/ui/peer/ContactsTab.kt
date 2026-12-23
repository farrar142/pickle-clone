package kr.co.sandcorp.pickle.ui.peer

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.ui.call.rememberPhoneList
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.Contacts
import kr.co.sandcorp.pickle.ui.EmptyState
import kr.co.sandcorp.pickle.ui.SubPage
import kr.co.sandcorp.pickle.ui.TabTitle

private const val ADD = "add"
private const val INBOX = "inbox"
private const val INVITE = "invite"
private const val CONFIRM = "confirm:"
private const val DETAIL = "detail:"
private const val ERRAND = "errand:"

/** 연락처 탭(명세 05 §10). 서버에 연락처 주소가 아직 없으면 「준비 중이에요」. */
@Composable
internal fun ContactsTab(title: Int) {
    val ui = LocalContacts.current ?: return EmptyState(title, R.string.empty_contacts)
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
        page == ADD -> SubPage(stringResource(R.string.contact_add), pop) { AddContact(ui, onInvite = { push(INVITE) }) { push(CONFIRM + it) } }
        page == INVITE -> SubPage(stringResource(R.string.invite_link_title), pop) { InviteLinksPage(ui) }
        page.startsWith(CONFIRM) -> SubPage(stringResource(R.string.contact_confirm), pop) {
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
private fun ContactList(ui: ContactsUi, title: Int, onAdd: () -> Unit, onInbox: (() -> Unit)?, onContact: (String) -> Unit) {
    val loader = rememberLoad<Contacts>(Unit) { ui.service.contacts() }
    if (loader.state is Load.Missing) return EmptyState(title, R.string.empty_contacts)
    // 들어가면 보이는 줄: 다른 피클의 말과 넣어 두지 않은 전화.
    val calls = rememberPhoneList()?.calls.orEmpty().count { !it.archived }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) { TabTitle(title) }
            if (loader.value != null) {
                TextButton(onClick = onAdd, modifier = Modifier.padding(end = PickleTheme.spacing.sm)) { Text(stringResource(R.string.contact_add)) }
            }
        }
        LoadContent(loader, R.string.contacts_failed) { list ->
            LazyColumn(Modifier.fillMaxSize()) {
                if (onInbox != null) item {
                    PeerRow(stringResource(R.string.peer_inbox), onClick = onInbox) {
                        Text("${list.inboxCount + calls}", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                    }
                }
                if (list.contacts.isEmpty()) item {
                    Box(Modifier.fillParentMaxSize(), Alignment.Center) { Note(stringResource(R.string.contacts_empty)) }
                }
                items(list.contacts, key = { it.id }) { c ->
                    PeerRow(c.alias, stringResource(levelLabel(c.level)), onClick = { onContact(c.id) })
                }
            }
        }
    }
}

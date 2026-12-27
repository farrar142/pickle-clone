package app.pickleclone.ui.peer

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.CardState
import app.pickleclone.designsystem.EmptyView
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.QuoteBlock
import app.pickleclone.designsystem.StatusCard
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.PeerInboxItem
import app.pickleclone.protocol.PeerTalk
import app.pickleclone.ui.call.PhoneRecordScreen
import app.pickleclone.ui.call.phoneRows
import app.pickleclone.ui.call.rememberPhoneList
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.peer_add
import app.pickleclone.ui.resources.peer_block
import app.pickleclone.ui.resources.peer_block_message
import app.pickleclone.ui.resources.peer_block_title
import app.pickleclone.ui.resources.peer_dismiss
import app.pickleclone.ui.resources.peer_inbox
import app.pickleclone.ui.resources.peer_inbox_empty
import app.pickleclone.ui.resources.peer_of
import app.pickleclone.ui.resources.peer_outside
import app.pickleclone.ui.resources.peer_quoted
import app.pickleclone.ui.resources.phone_records_empty
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/** 「추가 대화」: 연락처에 없는 사람이 건 말. */
@Composable
fun PeerInboxScreen(talk: PeerTalk, onBack: () -> Unit) {
    val inbox = rememberLoaded(talk, INBOX_KEY) { talk.inbox() }
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var blocking by remember { mutableStateOf<PeerInboxItem?>(null) }
    var failure by remember { mutableStateOf<Failure?>(null) }
    fun run(call: suspend () -> ApiResult<Unit>) {
        if (busy) return
        busy = true
        scope.launch {
            failure = call().failure()
            busy = false
            inbox.reload()
        }
    }
    // null 이면 통화가 꺼져 있어 전화 줄이 없다.
    val phones = rememberPhoneList()
    var openPhone by rememberSaveable { mutableStateOf<String?>(null) }
    var showArchived by rememberSaveable { mutableStateOf(false) }
    openPhone?.let { id ->
        // 이름·넣어두기는 서버가 이벤트를 안 보내므로 돌아올 때 다시 읽는다.
        val close = {
            openPhone = null
            phones?.reload?.invoke()
            Unit
        }
        BackHandler(onBack = close)
        PhoneRecordScreen(id, close)
        return
    }
    // 목록에 상대 이름과 첫 말이 다 보이므로 열면 본 것이다.
    val context = LocalContext.current
    LaunchedEffect(inbox.value) { inbox.value?.let { items -> SeenRecords.add(context, items.map { it.errandId }) } }
    PeerPage(stringResource(Res.string.peer_inbox), onBack) {
        val items = inbox.value
        when {
            items == null -> LoadingOrFailed(inbox.failure, inbox.reload)
            items.isEmpty() && phones != null && phones.calls == null && !phones.failed -> LoadingOrFailed(null, phones.reload)
            items.isEmpty() && phones?.failed != true && phones?.calls.isNullOrEmpty() ->
                EmptyView(stringResource(if (phones == null) Res.string.peer_inbox_empty else Res.string.phone_records_empty))
            else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(vertical = PickleTheme.spacing.md), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
                items(items, key = { it.errandId }) { item ->
                    StatusCard(CardState.Waiting, Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)) {
                        Text(stringResource(Res.string.peer_of, item.name), style = MaterialTheme.typography.titleMedium)
                        QuoteBlock(stringResource(Res.string.peer_outside)) {
                            Text(stringResource(Res.string.peer_quoted, item.firstLine), style = MaterialTheme.typography.bodyMedium)
                        }
                        Column {
                            PickleButton(stringResource(Res.string.peer_add), { run { talk.addFromInbox(item.errandId) } }, Modifier.fillMaxWidth(), enabled = !busy)
                            PickleButton(stringResource(Res.string.peer_block), { blocking = item }, Modifier.fillMaxWidth(), ButtonKind.TextDanger, !busy)
                        }
                    }
                }
                if (phones != null) phoneRows(phones, showArchived, { showArchived = !showArchived }) { openPhone = it }
            }
        }
    }
    blocking?.let { item ->
        PickleConfirmDialog(
            title = stringResource(Res.string.peer_block_title, item.name),
            message = stringResource(Res.string.peer_block_message),
            confirm = stringResource(Res.string.peer_block),
            dismiss = stringResource(Res.string.peer_dismiss),
            danger = true,
            onDismiss = { blocking = null },
            onConfirm = {
                blocking = null
                run { talk.blockFromInbox(item.errandId) }
            },
        )
    }
    FailureDialog(failure) { failure = null }
}

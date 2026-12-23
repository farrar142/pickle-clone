package kr.co.sandcorp.pickle.ui.peer

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.PeerInboxItem
import kr.co.sandcorp.pickle.protocol.PeerTalk
import kr.co.sandcorp.pickle.ui.SubPage
import kr.co.sandcorp.pickle.ui.call.PhoneRecordScreen
import kr.co.sandcorp.pickle.ui.call.phoneRows
import kr.co.sandcorp.pickle.ui.call.rememberPhoneList

/** 「추가 대화」: 연락처에 없는 사람이 건 말. */
@Composable
internal fun PeerInboxScreen(talk: PeerTalk, onBack: () -> Unit) {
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
    SubPage(stringResource(R.string.peer_inbox), onBack) {
        val items = inbox.value
        when {
            items == null -> LoadingOrFailed(inbox.failure, inbox.reload)
            items.isEmpty() && phones != null && phones.calls == null && !phones.failed -> LoadingOrFailed(null, phones.reload)
            items.isEmpty() && phones?.failed != true && phones?.calls.isNullOrEmpty() -> Box(Modifier.fillMaxSize(), Alignment.Center) {
                Text(stringResource(if (phones == null) R.string.peer_inbox_empty else R.string.phone_records_empty), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            else -> LazyColumn(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
                items(items, key = { it.errandId }) { item ->
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .padding(horizontal = PickleTheme.spacing.screenHorizontal)
                            .background(MaterialTheme.colorScheme.surface, PickleTheme.shapes.card)
                            .padding(PickleTheme.spacing.cardPadding),
                        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
                    ) {
                        Text(item.name, style = MaterialTheme.typography.titleSmall)
                        Text(item.firstLine, style = MaterialTheme.typography.bodyMedium)
                        Row(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                            Button(onClick = { run { talk.addFromInbox(item.errandId) } }, enabled = !busy) { Text(stringResource(R.string.peer_add)) }
                            OutlinedButton(onClick = { blocking = item }, enabled = !busy) { Text(stringResource(R.string.peer_block)) }
                        }
                    }
                }
                if (phones != null) phoneRows(phones, showArchived, { showArchived = !showArchived }) { openPhone = it }
            }
        }
    }
    blocking?.let { item ->
        ConfirmDialog(stringResource(R.string.peer_block_confirm, item.name), stringResource(R.string.peer_block), { blocking = null }) {
            blocking = null
            run { talk.blockFromInbox(item.errandId) }
        }
    }
    FailureDialog(failure?.res, failure?.server) { failure = null }
}

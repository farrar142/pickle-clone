package app.pickleclone.ui.basics

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.EmptyView
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.ScreenHeader
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ContactTalks
import app.pickleclone.protocol.Conversation
import app.pickleclone.ui.localOf
import app.pickleclone.ui.monthDayTime
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.conversation_archive
import app.pickleclone.ui.resources.conversation_change_failed
import app.pickleclone.ui.resources.conversation_delete
import app.pickleclone.ui.resources.conversation_delete_active
import app.pickleclone.ui.resources.conversation_delete_message
import app.pickleclone.ui.resources.conversation_delete_title
import app.pickleclone.ui.resources.conversation_rename
import app.pickleclone.ui.resources.conversation_rename_label
import app.pickleclone.ui.resources.conversation_unarchive
import app.pickleclone.ui.resources.conversations_archived
import app.pickleclone.ui.resources.conversations_archived_empty
import app.pickleclone.ui.resources.conversations_empty
import app.pickleclone.ui.resources.conversations_failed
import app.pickleclone.ui.resources.conversations_inbound
import app.pickleclone.ui.resources.conversations_more
import app.pickleclone.ui.resources.conversations_title
import app.pickleclone.ui.resources.group_save
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

private const val TITLE_MAX = 40

/** 추가 대화와 넣어둔 대화(명세 16 §9): 용건과 전화 기록을 최신 순 한 목록으로. 길게 누르면 이름 변경·넣어두기·삭제. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun ConversationsScreen(talks: ContactTalks, onBack: () -> Unit, onErrand: ((String) -> Unit)?, onPhone: ((String) -> Unit)?) {
    var archived by rememberSaveable { mutableStateOf(false) }
    var version by remember { mutableIntStateOf(0) }
    var items by remember(archived) { mutableStateOf<List<Conversation>?>(null) }
    var next by remember(archived) { mutableStateOf<String?>(null) }
    var failed by remember(archived) { mutableStateOf(false) }
    var changeFailed by remember { mutableStateOf(false) }
    var picked by remember { mutableStateOf<Conversation?>(null) }
    var renaming by remember { mutableStateOf<Pair<Conversation, String>?>(null) }
    var deleting by remember { mutableStateOf<Conversation?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(talks, archived, version) {
        failed = false
        val r = talks.conversations(archived)
        if (r is ApiResult.Ok) {
            items = r.value.items
            next = r.value.next
        } else {
            failed = true
        }
    }
    fun change(call: suspend () -> ApiResult<Unit>) {
        changeFailed = false
        scope.launch {
            if (call() is ApiResult.Ok) version++ else changeFailed = true
        }
    }
    Column(Modifier.fillMaxSize()) {
        ScreenHeader(
            stringResource(if (archived) Res.string.conversations_archived else Res.string.conversations_title),
            onBack = { if (archived) archived = false else onBack() },
            line = true,
            actions = {
                if (!archived) PickleButton(stringResource(Res.string.conversations_archived), { archived = true }, kind = ButtonKind.Text)
            },
        )
        if (changeFailed) ErrorBox(stringResource(Res.string.conversation_change_failed))
        val list = items
        when {
            list == null && failed -> LoadFailed(stringResource(Res.string.conversations_failed), { version++ })
            list == null -> Progress()
            list.isEmpty() -> EmptyView(stringResource(if (archived) Res.string.conversations_archived_empty else Res.string.conversations_empty))
            else -> LazyColumn(Modifier.fillMaxSize()) {
                items(list, key = { it.kind + it.id }) { item ->
                    val open = if (item.kind == "phone") onPhone else onErrand
                    val inbound = if (item.inbound) stringResource(Res.string.conversations_inbound) else null
                    ListRow(
                        item.name.ifBlank { item.title },
                        Modifier.combinedClickable(onClick = { open?.invoke(item.id) }, onLongClick = { picked = item }),
                        detail = listOfNotNull(inbound ?: item.title.takeIf { it.isNotBlank() }, localOf(item.at)?.monthDayTime()).joinToString(" · "),
                    )
                }
                next?.let { cursor ->
                    item {
                        PickleButton(
                            stringResource(Res.string.conversations_more),
                            {
                                scope.launch {
                                    val r = talks.conversations(archived, cursor)
                                    if (r is ApiResult.Ok) {
                                        items = items.orEmpty() + r.value.items
                                        next = r.value.next
                                    } else {
                                        changeFailed = true
                                    }
                                }
                            },
                            Modifier.fillMaxWidth(),
                            ButtonKind.Text,
                        )
                    }
                }
            }
        }
    }
    picked?.let { item ->
        PickleConfirmDialog(
            title = item.name.ifBlank { item.title },
            message = if (item.active) stringResource(Res.string.conversation_delete_active) else null,
            confirm = null,
            onConfirm = {},
            onDismiss = { picked = null },
        ) {
            // 걸어 온 전화는 지우기만 한다.
            if (!item.inbound) {
                PickleButton(stringResource(Res.string.conversation_rename), { picked = null; renaming = item to item.title }, Modifier.fillMaxWidth(), ButtonKind.Text)
                PickleButton(
                    stringResource(if (item.archived) Res.string.conversation_unarchive else Res.string.conversation_archive),
                    {
                        picked = null
                        change { talks.archiveConversation(item, !item.archived) }
                    },
                    Modifier.fillMaxWidth(),
                    ButtonKind.Text,
                )
            }
            if (!item.active) {
                PickleButton(stringResource(Res.string.conversation_delete), { picked = null; deleting = item }, Modifier.fillMaxWidth(), ButtonKind.TextDanger)
            }
        }
    }
    renaming?.let { (item, title) ->
        PickleConfirmDialog(
            title = stringResource(Res.string.conversation_rename),
            confirm = stringResource(Res.string.group_save),
            dismiss = stringResource(Res.string.cancel),
            onDismiss = { renaming = null },
            onConfirm = {
                renaming = null
                change { talks.renameConversation(item, title.trim()) }
            },
        ) {
            PickleField(title, { renaming = item to it.take(TITLE_MAX) }, stringResource(Res.string.conversation_rename_label))
        }
    }
    deleting?.let { item ->
        PickleConfirmDialog(
            title = stringResource(Res.string.conversation_delete_title),
            message = stringResource(Res.string.conversation_delete_message),
            confirm = stringResource(Res.string.conversation_delete),
            dismiss = stringResource(Res.string.cancel),
            danger = true,
            onDismiss = { deleting = null },
            onConfirm = {
                deleting = null
                change { talks.deleteConversation(item) }
            },
        )
    }
}

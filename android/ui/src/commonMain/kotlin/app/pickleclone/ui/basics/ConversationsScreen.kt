package app.pickleclone.ui.basics

import app.pickleclone.ui.MoreButtons
import app.pickleclone.ui.Fold
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.ui.Alignment
import androidx.compose.foundation.layout.fillMaxWidth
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
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ContactTalks
import app.pickleclone.protocol.Conversation
import app.pickleclone.ui.BackHandler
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
import app.pickleclone.ui.resources.menu_back
import app.pickleclone.ui.resources.phone_status_active
import app.pickleclone.ui.resources.phone_status_cancelled
import app.pickleclone.ui.resources.phone_status_completed
import app.pickleclone.ui.resources.phone_status_declined
import app.pickleclone.ui.resources.phone_status_failed
import app.pickleclone.ui.resources.phone_status_no_answer
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

private const val TITLE_MAX = 40

/** 전화의 끝난 모양. 진행 중이면 「통화 중」. */
private fun outcomeText(item: Conversation): StringResource? = when {
    item.kind != "phone" -> null
    item.active -> Res.string.phone_status_active
    else -> when (item.outcome) {
        "done" -> Res.string.phone_status_completed
        "no_answer" -> Res.string.phone_status_no_answer
        "declined" -> Res.string.phone_status_declined
        "failed" -> Res.string.phone_status_failed
        "cancelled" -> Res.string.phone_status_cancelled
        else -> null
    }
}

/**
 * 왼쪽 메뉴의 추가 대화와 넣어둔 대화(명세 16 §9·21 §16.4): 용건과 전화 기록을 최신 순 한 목록으로. 길게 누르면 이름 변경·넣어두기·삭제.
 * 메뉴와 함께 밀리므로 스스로 스크롤하지 않는다.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun ConversationsSection(talks: ContactTalks, covered: Boolean, onErrand: ((String) -> Unit)?, onPhone: ((String) -> Unit)?) {
    var archived by rememberSaveable { mutableStateOf(false) }
    var version by remember { mutableIntStateOf(0) }
    var items by remember(archived) { mutableStateOf<List<Conversation>?>(null) }
    var next by remember(archived) { mutableStateOf<String?>(null) }
    var failed by remember(archived) { mutableStateOf(false) }
    var changeFailed by remember { mutableStateOf(false) }
    val fold = remember(archived) { Fold() }
    var picked by remember { mutableStateOf<Conversation?>(null) }
    var renaming by remember { mutableStateOf<Pair<Conversation, String>?>(null) }
    var deleting by remember { mutableStateOf<Conversation?>(null) }
    val scope = rememberCoroutineScope()
    // 상세에서 지우거나 바꾼 것이 있어, 덮였다 돌아오면 다시 읽는다.
    LaunchedEffect(talks, archived, version, covered) {
        if (covered) return@LaunchedEffect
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
    BackHandler(enabled = archived) { archived = false }
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().padding(start = PickleTheme.spacing.screenHorizontal, end = PickleTheme.spacing.xs), verticalAlignment = Alignment.CenterVertically) {
            if (archived) IconButton({ archived = false }) { Icon(painterResource(PickleIcons.ArrowBack), stringResource(Res.string.menu_back)) }
            Box(Modifier.weight(1f)) { SectionTitle(stringResource(if (archived) Res.string.conversations_archived else Res.string.conversations_title)) }
            if (!archived) IconButton({ archived = true }) { Icon(painterResource(PickleIcons.Tab.Archive.outlined), stringResource(Res.string.conversations_archived)) }
        }
        if (changeFailed) ErrorBox(stringResource(Res.string.conversation_change_failed))
        val list = items
        val state = Modifier.fillMaxWidth().height(PickleTheme.sizes.sideMenuState)
        when {
            list == null && failed -> LoadFailed(stringResource(Res.string.conversations_failed), { version++ }, state)
            list == null -> Box(state, Alignment.Center) { Progress() }
            list.isEmpty() -> EmptyView(stringResource(if (archived) Res.string.conversations_archived_empty else Res.string.conversations_empty), state)
            else -> {
                for (item in fold.shown(list)) {
                    val open = if (item.kind == "phone") onPhone else onErrand
                    val inbound = if (item.inbound) stringResource(Res.string.conversations_inbound) else null
                    val result = outcomeText(item)?.let { stringResource(it) }
                    ListRow(
                        item.name.ifBlank { item.title },
                        Modifier.combinedClickable(onClick = { open?.invoke(item.id) }, onLongClick = { picked = item }),
                        detail = listOfNotNull(inbound ?: item.title.takeIf { it.isNotBlank() }, result, localOf(item.at)?.monthDayTime()).joinToString(" · "),
                    )
                }
                MoreButtons(
                    fold,
                    list.size,
                    next != null,
                    stringResource(Res.string.conversations_more),
                    {
                        next?.let { cursor ->
                            scope.launch {
                                val r = talks.conversations(archived, cursor)
                                if (r is ApiResult.Ok) {
                                    items = items.orEmpty() + r.value.items
                                    next = r.value.next
                                } else {
                                    changeFailed = true
                                }
                            }
                        }
                    },
                    Modifier.fillMaxWidth(),
                )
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

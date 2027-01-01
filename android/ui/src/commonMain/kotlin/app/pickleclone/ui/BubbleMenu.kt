package app.pickleclone.ui

import app.pickleclone.ui.resources.bubble_share_screen
import app.pickleclone.ui.resources.bubble_share_files
import app.pickleclone.ui.resources.bubble_share
import org.jetbrains.compose.resources.StringResource
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SystemTextSize
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ReplyQuote
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.bubble_reply
import app.pickleclone.ui.resources.bubble_rewind
import app.pickleclone.ui.resources.report_bad_answer
import app.pickleclone.ui.resources.reply_deleted
import androidx.compose.runtime.rememberCoroutineScope
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.protocol.ApiResult
import app.pickleclone.ui.peer.LocalContacts
import app.pickleclone.ui.resources.confirm
import app.pickleclone.ui.resources.error_save_failed
import app.pickleclone.ui.resources.never_added
import app.pickleclone.ui.resources.never_anyone
import app.pickleclone.ui.resources.never_person
import app.pickleclone.ui.resources.never_someone
import app.pickleclone.ui.resources.sharing_group_empty
import app.pickleclone.protocol.Contact
import app.pickleclone.designsystem.ListRow
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/** 말풍선에서 할 수 있는 것과 답장하려고 고른 말. 두지 않으면 메뉴가 없다. */
data class BubbleActions(
    val replying: ReplyQuote? = null,
    val onReply: (ChatItem) -> Unit = {},
    val onCancelReply: () -> Unit = {},
    /** 「이 말부터 지우기」 확인 창을 연다. */
    val onRewind: (messageId: String) -> Unit = {},
    /** 인용한 말의 자리로 간다. */
    val onOpenQuote: (seq: Long) -> Unit = {},
)

val LocalBubbleActions = compositionLocalOf<BubbleActions?> { null }

/** 지금 말풍선의 메뉴를 여는 길. */
internal val LocalBubbleHold = compositionLocalOf<(() -> Unit)?> { null }

/** 서버가 받는 「말하지 않는 것」 한 줄의 길이. */
private const val NEVER_LENGTH = 500

/** 말풍선 메뉴: 답장, 말하지 않기(명세 21 §16.15), 이 말부터 지우기(명세 18 §5). 위에는 답장한 말 한 줄이 붙는다. */
@Composable
internal fun BubbleMenu(item: ChatItem, bubble: @Composable () -> Unit) {
    val actions = LocalBubbleActions.current
    val reports = LocalReports.current
    var open by remember(item.key) { mutableStateOf(false) }
    val contacts = LocalContacts.current?.service
    val scope = rememberCoroutineScope()
    // 말하지 않는 것에 넣은 결과. 참이면 넣었고 거짓이면 실패다.
    var kept by remember(item.key) { mutableStateOf<Boolean?>(null) }
    // 상대를 고르는 창에 보일 연락처. null 이면 창이 없다.
    var people by remember(item.key) { mutableStateOf<List<Contact>?>(null) }
    fun never(contactId: String?) {
        open = false
        people = null
        val said = item.text.orEmpty().trim().take(NEVER_LENGTH)
        scope.launch { kept = contacts?.addNever(said, contactId) is ApiResult.Ok }
    }
    val share = rememberBubbleShare(LocalAttachments.current?.library)
    val mine = item.role == "user"
    val quote = item.replyTo
    Box {
        Column(Modifier.fillMaxWidth(), horizontalAlignment = if (mine) Alignment.End else Alignment.Start) {
            if (quote != null) {
                val seq = quote.seq.takeUnless { quote.deleted }
                Text(
                    "↩ " + if (quote.deleted) stringResource(Res.string.reply_deleted) else quote.text.replace('\n', ' '),
                    Modifier.heightIn(min = PickleTheme.sizes.touchTarget)
                        .then(if (actions != null && seq != null) Modifier.clickable(role = Role.Button) { actions.onOpenQuote(seq) } else Modifier),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            val hold = if (actions != null && item.messageId != null) ({ open = true }) else null
            CompositionLocalProvider(LocalBubbleHold provides hold) { bubble() }
        }
        if (open && actions != null) {
            DropdownMenu(expanded = true, onDismissRequest = { open = false }) {
                SystemTextSize {
                    DropdownMenuItem(
                        text = { Text(stringResource(Res.string.bubble_reply)) },
                        onClick = {
                            open = false
                            actions.onReply(item)
                        },
                    )
                    val id = item.messageId
                    val files = item.attachments.filter { !it.deleted }
                    fun entry(label: StringResource, action: () -> Unit): @Composable () -> Unit = {
                        DropdownMenuItem(
                            text = { Text(stringResource(label)) },
                            onClick = {
                                open = false
                                action()
                            },
                        )
                    }
                    if (!item.text.isNullOrBlank()) entry(Res.string.bubble_share) { share.text(item.text.orEmpty()) }()
                    if (files.isNotEmpty()) entry(Res.string.bubble_share_files) { share.files(files) }()
                    entry(Res.string.bubble_share_screen) { share.screen() }()
                    val said = item.text.orEmpty().trim()
                    if (contacts != null && said.isNotEmpty()) {
                        DropdownMenuItem(text = { Text(stringResource(Res.string.never_anyone)) }, onClick = { never(null) })
                        val peer = item.peer
                        if (peer != null) {
                            DropdownMenuItem(text = { Text(stringResource(Res.string.never_person, peer.name)) }, onClick = { never(peer.contactId) })
                        } else {
                            DropdownMenuItem(
                                text = { Text(stringResource(Res.string.never_someone)) },
                                onClick = {
                                    open = false
                                    scope.launch {
                                        val found = (contacts.contacts() as? ApiResult.Ok)?.value?.contacts
                                        if (found == null) kept = false else people = found
                                    }
                                },
                            )
                        }
                    }
                    if (mine && id != null && !item.pending) {
                        DropdownMenuItem(
                            text = { Text(stringResource(Res.string.bubble_rewind)) },
                            onClick = {
                                open = false
                                actions.onRewind(id)
                            },
                        )
                    }
                    if (!mine && !item.external && reports != null) {
                        DropdownMenuItem(
                            text = { Text(stringResource(Res.string.report_bad_answer)) },
                            onClick = {
                                open = false
                                reports.asking = item.text.orEmpty()
                            },
                        )
                    }
                }
            }
        }
    }
    people?.let { list ->
        PickleConfirmDialog(title = stringResource(Res.string.never_someone), confirm = null, onConfirm = {}, onDismiss = { people = null }) {
            Column(Modifier.heightIn(max = PickleTheme.sizes.touchTarget * 6).verticalScroll(rememberScrollState())) {
                if (list.isEmpty()) Text(stringResource(Res.string.sharing_group_empty))
                for (c in list) ListRow(c.shownName, onClick = { never(c.id) })
            }
        }
    }
    kept?.let { ok ->
        PickleConfirmDialog(
            title = stringResource(if (ok) Res.string.never_added else Res.string.error_save_failed),
            confirm = stringResource(Res.string.confirm),
            onConfirm = { kept = null },
            onDismiss = { kept = null },
        )
    }
}

/** 말풍선을 길게 누르면 메뉴를 연다. 메뉴가 없는 자리에서는 피클의 말에 「답이 이상함」만 묻는다. */
@Composable
internal fun Modifier.bubbleHold(item: ChatItem): Modifier {
    val hold = LocalBubbleHold.current ?: return reportAnswer(item.text.orEmpty(), own = item.role == "user" || item.external)
    val label = stringResource(Res.string.bubble_reply)
    return pointerInput(item.key) { detectTapGestures(onLongPress = { hold() }) }
        .semantics {
            onLongClick(label) {
                hold()
                true
            }
        }
}

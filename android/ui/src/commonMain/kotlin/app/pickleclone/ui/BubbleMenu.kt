package app.pickleclone.ui

import app.pickleclone.ui.resources.bubble_share_screen
import app.pickleclone.ui.resources.bubble_share_files
import app.pickleclone.ui.resources.bubble_share
import org.jetbrains.compose.resources.StringResource
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleDialog
import app.pickleclone.ui.peer.rememberShareOut
import app.pickleclone.ui.resources.bubble_copied
import app.pickleclone.ui.resources.bubble_copy
import app.pickleclone.ui.resources.bubble_select
import app.pickleclone.ui.resources.bubble_select_close
import app.pickleclone.ui.resources.reaction_failed
import app.pickleclone.ui.resources.reply_to_me
import app.pickleclone.ui.resources.reply_to_name
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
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
    /** 반응을 달거나 뗀다. 못 했으면 false. */
    val onReact: (suspend (messageId: String, emoji: String, on: Boolean) -> Boolean)? = null,
    /** 답장 라벨에 쓰는 피클 이름. */
    val pickleName: String? = null,
)

/** 입력칸 위에 잠깐 보이는 한 줄(복사했어요·실패). */
internal class ChatNotice(val scope: CoroutineScope) {
    var text by mutableStateOf<StringResource?>(null)
}

internal val LocalChatNotice = compositionLocalOf<ChatNotice?> { null }

/** 「나에게 답장」·「…에게 답장」. 누가 한 말인지 모르면 null. */
@Composable
internal fun replyLabel(quote: ReplyQuote, pickleName: String?): String? = when (quote.role) {
    "user" -> stringResource(Res.string.reply_to_me)
    "pickle" -> stringResource(Res.string.reply_to_name, pickleName ?: appName())
    else -> null
}

/** 말풍선의 반응 줄에서 하나를 달거나 뗀다. */
@Composable
internal fun rememberReact(item: ChatItem): ((String) -> Unit)? {
    val react = LocalBubbleActions.current?.onReact ?: return null
    val notice = LocalChatNotice.current ?: return null
    val display = LocalDisplay.current
    val id = item.messageId?.takeUnless { item.pending || item.kind != "text" } ?: return null
    return { emoji ->
        val on = emoji !in item.reactions
        if (on) display?.useEmoji(emoji)
        notice.scope.launch { if (!react(id, emoji, on)) notice.text = Res.string.reaction_failed }
    }
}

val LocalBubbleActions = compositionLocalOf<BubbleActions?> { null }

/** 지금 말풍선의 메뉴를 여는 길. */
internal val LocalBubbleHold = compositionLocalOf<(() -> Unit)?> { null }

/** 서버가 받는 「말하지 않는 것」 한 줄의 길이. */
private const val NEVER_LENGTH = 500

/** 말풍선 메뉴: 반응, 답장, 복사, 말하지 않기(명세 21 §16.15), 이 말부터 지우기(명세 18 §5, 21 §16.1). 위에는 답장한 말 한 줄이 붙는다. */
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
    val out = rememberShareOut()
    val notice = LocalChatNotice.current
    val react = rememberReact(item)
    val recent = LocalDisplay.current?.recentEmojis ?: DEFAULT_EMOJIS
    var picking by remember(item.key) { mutableStateOf(false) }
    var selecting by remember(item.key) { mutableStateOf(false) }
    val mine = item.role == "user"
    val quote = item.replyTo
    Box {
        Column(Modifier.fillMaxWidth(), horizontalAlignment = if (mine) Alignment.End else Alignment.Start) {
            if (quote != null) {
                val seq = quote.seq.takeUnless { quote.deleted }
                replyLabel(quote, actions?.pickleName)?.let {
                    Text(it, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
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
                    if (react != null) {
                        QuickReactions(
                            recent, item.reactions,
                            onPick = { open = false; react(it) },
                            onMore = { open = false; picking = true },
                        )
                    }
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
                    if (!item.text.isNullOrBlank()) {
                        entry(Res.string.bubble_copy) {
                            out.copy(item.text.orEmpty())
                            notice?.text = Res.string.bubble_copied
                        }()
                        entry(Res.string.bubble_select) { selecting = true }()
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
        if (picking && react != null) {
            EmojiSheet(item.reactions, onPick = { picking = false; react(it) }, onDismiss = { picking = false })
        }
        if (selecting) SelectTextDialog(item.text.orEmpty()) { selecting = false }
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

/** 글의 일부를 골라 복사하는 창. */
@Composable
private fun SelectTextDialog(text: String, onClose: () -> Unit) {
    PickleDialog(onDismissRequest = onClose) {
        Surface(shape = PickleTheme.shapes.card, color = PickleTheme.colors.surfaceRaised) {
            Column(Modifier.fillMaxWidth().padding(PickleTheme.spacing.lg)) {
                SelectionContainer(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                    Text(text, style = MaterialTheme.typography.bodyLarge)
                }
                PickleButton(stringResource(Res.string.bubble_select_close), onClose, Modifier.align(Alignment.End), kind = ButtonKind.Text)
            }
        }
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

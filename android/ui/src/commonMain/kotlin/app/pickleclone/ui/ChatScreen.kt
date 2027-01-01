package app.pickleclone.ui

import androidx.compose.runtime.saveable.rememberSaveable
import app.pickleclone.ui.resources.choice_more
import app.pickleclone.ui.resources.choice_less
import app.pickleclone.ui.resources.conversation_alerts_off
import app.pickleclone.ui.resources.conversation_info
import androidx.compose.material3.IconButton
import kotlinx.coroutines.delay
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.rememberCoroutineScope
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.ui.resources.invite_action
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.semantics
import app.pickleclone.designsystem.CardState
import app.pickleclone.designsystem.MarkdownText
import app.pickleclone.designsystem.PickleHeader
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.StatusCard
import app.pickleclone.designsystem.Text
import app.pickleclone.designsystem.LinkText
import app.pickleclone.designsystem.isLargeText
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatMemory
import app.pickleclone.protocol.OlderHistory
import androidx.compose.material3.Surface
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.SendState
import app.pickleclone.protocol.lastSendState
import app.pickleclone.protocol.ConnectionState
import app.pickleclone.ui.dictation.DictationInput
import app.pickleclone.ui.dictation.rememberDictationInput
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.attach_missing
import app.pickleclone.ui.resources.call_start
import app.pickleclone.ui.resources.card_band_choice
import app.pickleclone.ui.resources.chat_ask_needed
import app.pickleclone.ui.resources.chat_failed
import app.pickleclone.ui.resources.answer_continue
import app.pickleclone.ui.resources.answer_continue_message
import app.pickleclone.ui.resources.answer_interrupted
import app.pickleclone.ui.resources.draft_insert
import app.pickleclone.ui.resources.suggest_dinner
import app.pickleclone.ui.resources.suggest_news
import app.pickleclone.ui.resources.suggest_schedule
import app.pickleclone.ui.resources.chat_input_hint
import app.pickleclone.ui.resources.chat_offline
import app.pickleclone.ui.resources.chat_pending
import app.pickleclone.ui.resources.send_delivered
import app.pickleclone.ui.resources.send_offline
import app.pickleclone.ui.resources.send_queued
import app.pickleclone.ui.resources.send_read
import app.pickleclone.ui.resources.send_returned
import app.pickleclone.ui.resources.send_sent
import app.pickleclone.ui.resources.send_unconfirmed
import app.pickleclone.ui.resources.chat_send
import app.pickleclone.ui.resources.chat_takeover_needed
import app.pickleclone.ui.resources.choice_picked
import app.pickleclone.ui.resources.vault_card_in_chat
import app.pickleclone.ui.resources.vault_input_needed
import app.pickleclone.vault.containsCardNumber
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

/** 채팅 탭: 대화 상단·말풍선 목록·입력창. 다른 기능의 화면은 부르는 쪽이 슬롯으로 넣는다. */
@Composable
fun ChatTab(
    pickleName: String?,
    state: ChatState,
    draft: String,
    onDraft: (String) -> Unit,
    onSend: (String) -> Unit,
    onChoose: (String, String) -> Unit,
    onRetry: (String) -> Unit,
    cards: CardsUi,
    focusCardId: String?,
    onCardFocused: () -> Unit,
    onLoadOlder: () -> Unit,
    onProfile: (() -> Unit)?,
    /** 통화를 걸 수 없으면 null. 부르는 값은 피클 이름. */
    startCall: ((String) -> Unit)?,
    /** 상단 바로 아래의 띠(접은 통화). */
    banner: @Composable () -> Unit,
    bubbleExtras: @Composable (ChatItem) -> Unit,
    /** 옛 구간(검색에서 간 자리)의 동작. */
    window: ChatWindowActions = ChatWindowActions(),
    /** 머리의 「초대」. 쓸 수 없으면 null. */
    onInvite: (() -> Unit)? = null,
    /** 머리의 「대화 정보」. */
    onInfo: (() -> Unit)? = null,
    /** 대화 알림을 꺼 두었다: 이름 옆에 종 표시를 둔다. */
    muted: Boolean = false,
    rejections: SendRejections = SendRejections(),
    memory: ChatMemory = object : ChatMemory {},
) {
    val focus = LocalFocusManager.current
    val name = pickleName ?: appName()
    // 키보드가 떠 있는 채로 내가 답할 카드가 오면, 쓰던 글이 없을 때는 키보드를 내려 카드 제목까지 보이게 한다.
    var composing by remember { mutableStateOf(false) }
    val asked = state.items.lastOrNull { !it.isInputCard && it.isDecisionCard(state) }?.key
    val attachments = LocalAttachments.current
    val tray = attachments?.tray?.state?.collectAsState()?.value
    // 연결이 새로 붙을 때마다 서버의 한도를 다시 본다.
    LaunchedEffect(attachments, state.helloCount) { attachments?.tray?.refreshPolicy() }
    LaunchedEffect(asked) { if (asked != null && composing && draft.isBlank()) focus.clearFocus() }
    // 아래에서 채운다: 누른 채 말한 글을 지금 보낼 수 있으면 보낸다.
    var sendHeld by remember { mutableStateOf<(String) -> Boolean>({ false }) }
    val dictation = rememberDictationInput(draft, onDraft) { sendHeld(it) }
    // 서버가 거절한 말: 쓰던 것이 없으면 글과 첨부를 입력창에 되돌리고, 있으면 말풍선을 실패로 둔다(명세 21 §16.2).
    var returned by remember { mutableStateOf<String?>(null) }
    var returnedOffline by remember { mutableStateOf(false) }
    LaunchedEffect(state.rejected) {
        val id = state.rejected ?: return@LaunchedEffect
        val item = state.items.firstOrNull { it.clientId == id && it.failed }
        if (item != null && draft.isBlank() && attachments?.tray?.state?.value?.items.orEmpty().isEmpty()) {
            returned = item.text.orEmpty()
            returnedOffline = state.rejectedOffline
            onDraft(item.text.orEmpty())
            attachments?.tray?.restore(item.attachments)
            rejections.onReturned(id)
        } else {
            rejections.onKept()
        }
    }
    val scope = rememberCoroutineScope()
    val notice = remember { ChatNotice(scope) }
    LaunchedEffect(notice.text) {
        if (notice.text != null) {
            delay(NOTICE_MS)
            notice.text = null
        }
    }
    val usage = LocalUsage.current
    // 끊겨 있던 동안의 `usage.changed` 는 다시 읽어 맞춘다.
    LaunchedEffect(usage, state.helloCount) { usage?.refresh() }
    val exhausted = usage?.blocked == true
    sendHeld = { text ->
        val can = !exhausted && !containsCardNumber(text) && tray?.canSend != false
        if (can) {
            returned = null
            onSend(text)
        }
        can
    }
    BoxWithConstraints(Modifier.fillMaxSize().then(dictation?.dismissOnPress ?: Modifier)) {
    // 가로 화면에 키보드가 뜨면 남는 높이가 적어, 머리글을 접어 입력 칸에 내준다.
    val low = maxHeight < PickleTheme.sizes.lowChat
    CompositionLocalProvider(LocalChatNotice provides notice) {
        Column(Modifier.fillMaxSize()) {
            // 다른 화면이 덮으면 키보드는 내린다.
            fun leaving(open: (() -> Unit)?): (() -> Unit)? = open?.let { { focus.clearFocus(); it() } }
            if (!low) ChatHeader(pickleName, state, leaving(onProfile), leaving(onInvite), leaving(onInfo), muted)
            banner()
            // 입력 카드가 열려 있는 동안 채팅은 캡처되지 않는다(명세 03 §2).
            if (cards.vault != null && hasOpenInputCard(state)) SecureScreen()
            val old = state.window
            // 찾아간 말풍선을 받지 못했으면 지금 채팅은 그대로 둔다.
            if (old != null && old.items.isNotEmpty()) {
                ChatWindowList(state, old, cards, onChoose, onRetry, window, Modifier.weight(1f).fillMaxWidth(), bubbleExtras)
            } else {
                Box(Modifier.weight(1f).fillMaxWidth()) {
                    val continueText = stringResource(Res.string.answer_continue_message)
                    val extras: @Composable (ChatItem) -> Unit = { item ->
                        bubbleExtras(item)
                        // 쓰던 글이 있으면 지우지 않고 뒤에 잇는다.
                        item.drafts.forEach { text ->
                            PickleButton(stringResource(Res.string.draft_insert), { onDraft(if (draft.isBlank()) text else "$draft\n$text") }, kind = ButtonKind.Outline)
                        }
                        // 도중에 끊긴 답은 마지막 말일 때 이어서 답하게 한다.
                        if (item.interrupted) InterruptedLine(onContinue = { onSend(continueText) }.takeIf { item.key == state.items.lastOrNull()?.key })
                    }
                    ChatList(state, cards, onChoose, onRetry, focusCardId, onCardFocused, onLoadOlder, Modifier.fillMaxSize(), extras, memory = memory, onDrag = { composing.also { if (it) focus.clearFocus() } })
                    if (old != null) WindowOpening(old, window.onClose)
                }
            }
            // 카드 번호는 보내지 않고 초안에 남긴다(명세 03 §6).
            val cardNumber = remember(draft) { containsCardNumber(draft) }
            if (cardNumber) {
                Text(
                    stringResource(Res.string.vault_card_in_chat),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal),
                )
            }
            notice.text?.let {
                Text(
                    stringResource(it),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal).semantics { liveRegion = LiveRegionMode.Polite },
                )
            }
            if (returned != null && returned == draft) {
                Text(
                    stringResource(if (returnedOffline) Res.string.send_offline else Res.string.send_returned),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal).semantics { liveRegion = LiveRegionMode.Polite },
                )
            }
            ReplyBar()
            if (showsSuggestions(state) && draft.isBlank()) SuggestionCards(onSend)
            if (attachments != null && tray != null) AttachmentTrayRow(tray, attachments)
            val onCall: (() -> Unit)? = if (startCall != null) {
                {
                    focus.clearFocus()
                    startCall(name)
                }
            } else {
                null
            }
            dictation?.notice?.invoke()
            UsageBlockedLine()
            if (dictation?.holding == true) dictation.heldBar()
            if (dictation?.active == true && !dictation.holding) {
                dictation.bar()
            } else {
                InputBar(
                    draft, onDraft, onCall, blocked = cardNumber, onFocus = { composing = it },
                    attached = tray != null && tray.items.isNotEmpty(),
                    uploaded = tray?.canSend != false,
                    leading = { if (attachments != null && tray != null) AttachButton(attachments, tray, enabled = !exhausted) },
                    dictation = dictation,
                    off = exhausted,
                    // 낮은 화면(가로 + 키보드)에서는 두 줄까지만 늘고 그 안에서 민다.
                    maxLines = if (low) 2 else COMPOSER_MAX_LINES,
                ) {
                    returned = null
                    onSend(it)
                }
            }
        }
    }
    }
}

private const val NOTICE_MS = 2_500L

/** 거절된 말을 처리한 결과를 알린다. */
class SendRejections(
    /** 입력창에 되돌렸다: 말풍선을 지운다. */
    val onReturned: (clientId: String) -> Unit = {},
    /** 말풍선에 실패로 남긴다. */
    val onKept: () -> Unit = {},
)

/** 상단: 메뉴, 피클 그림·이름·상태 줄, 초대. */
@Composable
private fun ChatHeader(pickleName: String?, state: ChatState, onProfile: (() -> Unit)?, onInvite: (() -> Unit)?, onInfo: (() -> Unit)?, muted: Boolean) {
    // 상태 줄: 서버가 알려 준 것이 우선이고, 끊겼으면 연결하는 중임을 알린다.
    val offline = !(state.connection == ConnectionState.Online || (!state.loaded && state.connection != ConnectionState.Offline))
    // 내가 답해야 할 카드가 있으면 머스터드 배지가 상태 줄을 대신한다.
    val waiting = if (offline) emptyList() else state.items.filter { it.isDecisionCard(state) }
    val ask = waiting.isNotEmpty()
    // 허락을 물은 카드가 하나라도 있으면 허락이다. 직접 하기뿐이면 해 달라고, 남은 입력 카드는 카드처럼 입력이라고 한다.
    val takeover = waiting.all { it.bundleRef?.startsWith("takeover-card@") == true }
    val input = waiting.all { it.isInputCard || it.bundleRef?.startsWith("takeover-card@") == true }
    val asked = when {
        takeover -> stringResource(Res.string.chat_takeover_needed)
        input -> stringResource(Res.string.vault_input_needed)
        waiting.all { item -> state.cards[item.cardId]?.state?.isChoice() == true } -> stringResource(Res.string.card_band_choice)
        else -> stringResource(Res.string.chat_ask_needed)
    }
    val line = if (ask) asked else state.status ?: if (offline) stringResource(Res.string.chat_offline) else null
    PickleHeader(pickleName ?: appName(), status = line, ask = ask, onClick = onProfile, badge = {
        if (muted) Icon(painterResource(PickleIcons.NotificationsOff), contentDescription = stringResource(Res.string.conversation_alerts_off), Modifier.size(PickleTheme.spacing.lg), tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }) {
        if (onInvite != null) PickleButton(stringResource(Res.string.invite_action), onInvite, kind = ButtonKind.Text)
        if (onInfo != null) IconButton(onInfo) { Icon(painterResource(PickleIcons.MoreVert), contentDescription = stringResource(Res.string.conversation_info)) }
    }
}

@Composable
internal fun MessageRow(item: ChatItem, state: ChatState, cards: CardsUi, onChoose: (String, String) -> Unit, onRetry: (String) -> Unit, extras: @Composable (ChatItem) -> Unit) {
    val mine = item.role == "user"
    when (item.kind) {
        "card" -> { CardRow(item, state, cards); return }
        "file" -> { FileRow(item, cards.onOpenArtifact); return }
    }
    val choice = item.choice
    if (choice != null) {
        ChoiceCardView(choice, onPick = { id -> item.messageId?.let { onChoose(it, id) } })
        return
    }
    val files = item.attachments
    // 글도 첨부도 없는 말풍선(모르는 종류의 이벤트)은 빈 말풍선 대신 그리지 않는다.
    if (item.text.isNullOrBlank() && files.isEmpty()) return
    BubbleMenu(item) {
        Column(Modifier.fillMaxWidth(), horizontalAlignment = if (mine) Alignment.End else Alignment.Start) {
            val bg = if (mine) PickleTheme.colors.bubbleMine else PickleTheme.colors.bubbleAgent
            val fg = if (mine) PickleTheme.colors.onBubbleMine else PickleTheme.colors.onBubbleAgent
            val bubble = Modifier
                .widthIn(max = bubbleWidth())
                .background(bg, if (mine) PickleTheme.shapes.bubbleMine else PickleTheme.shapes.bubbleAgent)
                .padding(horizontal = PickleTheme.spacing.lg, vertical = PickleTheme.spacing.md)
                .bubbleHold(item)
            val pressLink = rememberLinkPress()
            if (files.isNotEmpty()) AttachmentBubble(files, item.seq)
            if (!item.text.isNullOrBlank()) {
                // 한도 안내는 서식이 없는 고정 글이라 화면 글처럼 어절 단위로 줄을 바꾼다.
                if (mine || item.external || item.usageLimitResetAt != null) LinkText(item.text.orEmpty(), color = fg, modifier = bubble, onLink = pressLink)
                else {
                    val connections = LocalOpenConnections.current
                    MarkdownText(item.text.orEmpty(), color = fg, modifier = bubble, names = if (connections == null) emptyList() else APP_NAMES, onName = { connections?.invoke() }, onLink = pressLink)
                }
                item.messageId?.let { LinkPreviewCard(it, item.text.orEmpty(), Modifier.widthIn(max = bubbleWidth()), pressLink) }
            }
            ReactionChips(item.reactions, rememberReact(item))
            extras(item)
            MessageTime(item.createdAt)
            if (mine) SendStateLine(item, state)
            if (item.unconfirmed) RetryLine(stringResource(Res.string.send_unconfirmed)) { item.clientId?.let(onRetry) }
            if (item.attachmentsMissing) Text(stringResource(Res.string.attach_missing), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.error)
            else if (item.failed) RetryLine(stringResource(Res.string.chat_failed)) { item.clientId?.let(onRetry) }
        }
    }
}

@Composable
private fun InterruptedLine(onContinue: (() -> Unit)?) {
    Text(stringResource(Res.string.answer_interrupted), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.error)
    if (onContinue != null) PickleButton(stringResource(Res.string.answer_continue), onContinue, kind = ButtonKind.Outline)
}

/** 아직 아무 말도 안 한 채팅: 인사만 있거나, 가입 때의 선택지에 답한 것까지다. */
private fun showsSuggestions(state: ChatState): Boolean {
    if (!state.loaded || state.window != null || state.older == OlderHistory.More) return false
    val answered = state.items.any { it.kind == "choice" && "selected" in it.body }
    return state.items.size <= (if (answered) 5 else 2) && state.items.all {
        when {
            it.role == "user" -> answered && it.clientId?.startsWith("choice:") == true
            it.kind == "choice" -> "selected" in it.body
            else -> it.kind == "text"
        }
    }
}

/** 빈 채팅의 할 만한 일. 누르면 그 말을 보낸다(명세 21 §16.2). */
@Composable
private fun SuggestionCards(onSend: (String) -> Unit) {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
    ) {
        for (res in listOf(Res.string.suggest_schedule, Res.string.suggest_dinner, Res.string.suggest_news)) {
            val text = stringResource(res)
            Surface(onClick = { onSend(text) }, shape = PickleTheme.shapes.card, color = MaterialTheme.colorScheme.surfaceContainer, modifier = Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget).semantics { role = Role.Button }) {
                Box(contentAlignment = Alignment.CenterStart) { Text(text, Modifier.padding(horizontal = PickleTheme.spacing.lg, vertical = PickleTheme.spacing.sm), style = MaterialTheme.typography.bodyMedium) }
            }
        }
    }
}

@Composable
private fun RetryLine(label: String, onClick: () -> Unit) {
    Text(label, Modifier.heightIn(min = PickleTheme.sizes.touchTarget).clickable(role = Role.Button, onClick = onClick), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.error)
}

/** 내 마지막 말 아래의 상태(보낼 차례·보냄·전달·읽음). */
@Composable
private fun SendStateLine(item: ChatItem, state: ChatState) {
    val online = state.connection == ConnectionState.Online
    val last = remember(state.items, state.receipts, online) { lastSendState(state.items, state.receipts, online) }
    if (last?.first != item.key) return
    val label = when (last.second) {
        SendState.Queued -> Res.string.send_queued
        SendState.Sending -> Res.string.chat_pending
        SendState.Sent -> Res.string.send_sent
        SendState.Delivered -> Res.string.send_delivered
        SendState.Read -> Res.string.send_read
    }
    Text(stringResource(label), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
private fun ChoiceCardView(choice: app.pickleclone.protocol.ChoiceCard, onPick: (String) -> Unit) {
    val scheme = MaterialTheme.colorScheme
    StatusCard(CardState.Waiting) {
        Text(choice.text, style = MaterialTheme.typography.bodyMedium)
        var more by rememberSaveable { mutableStateOf(false) }
        // 고른 것이 접힌 쪽에 있으면 펼쳐 둔다.
        val all = more || choice.options.indexOfFirst { it.id == choice.selected } >= CHOICES_SHOWN
        for ((index, o) in choice.options.take(if (all) choice.options.size else CHOICES_SHOWN).withIndex()) {
            val picked = choice.selected == o.id
            val answered = choice.selected != null
            val shape = PickleTheme.shapes.button
            // 고른 것은 초록 테두리와 ✓, 고르지 않은 것은 흐린 채움.
            Box(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = PickleTheme.sizes.button)
                    .then(
                        when {
                            picked -> Modifier.border(PickleTheme.sizes.askBorder, scheme.primary, shape)
                            answered -> Modifier.background(scheme.surfaceContainer, shape)
                            else -> Modifier.border(PickleTheme.sizes.buttonBorder, scheme.outline, shape)
                        },
                    )
                    .clickable(enabled = !answered, role = Role.Button) { onPick(o.id) }
                    .padding(horizontal = PickleTheme.spacing.lg, vertical = PickleTheme.spacing.sm),
                contentAlignment = Alignment.CenterStart,
            ) {
                val label = "${index + 1}. ${o.title}" + if (o.description.isNotEmpty()) ": ${o.description}" else ""
                Text(
                    if (picked) stringResource(Res.string.choice_picked, label) else label,
                    style = MaterialTheme.typography.labelLarge,
                    color = when {
                        picked -> scheme.primary
                        answered -> PickleTheme.colors.textOff
                        else -> scheme.onSurface
                    },
                )
            }
        }
        if (choice.options.size > CHOICES_SHOWN) {
            PickleButton(stringResource(if (all) Res.string.choice_less else Res.string.choice_more), { more = !all }, kind = ButtonKind.Text)
        }
    }
}

private const val CHOICES_SHOWN = 4

/** 답에 나오면 누를 수 있는 연결 앱 이름. */
private val APP_NAMES = listOf("Gmail", "지메일", "Outlook", "Google 캘린더", "구글 캘린더", "Google Calendar", "Google カレンダー", "Googleカレンダー", "네이버 메일", "Naver Mail", "Naverメール")

private const val COMPOSER_MAX_LINES = 6

/** 입력칸(둥근 테두리) 자리. 시험이 크기를 잰다. */
const val COMPOSER_TAG = "composer"

/** [blocked] 면 칸을 오류로 보이고 보내기를 끈다. */
@Composable
private fun InputBar(
    text: String,
    onText: (String) -> Unit,
    onCall: (() -> Unit)?,
    blocked: Boolean,
    onFocus: (Boolean) -> Unit,
    /** 붙인 것이 있다. 글 없이도 보낸다. */
    attached: Boolean,
    /** 붙인 것을 다 올렸다. */
    uploaded: Boolean,
    leading: @Composable () -> Unit,
    dictation: DictationInput?,
    maxLines: Int,
    /** 하루 한도에 닿았다. 쓰던 글은 두고 입력·마이크·첨부·통화를 끈다. */
    off: Boolean,
    onSend: (String) -> Unit,
) {
    val hint = stringResource(Res.string.chat_input_hint)
    // 입력창이 비어 있고 통화가 켜져 있으면 보내기 자리가 통화 버튼이다.
    val call = onCall?.takeIf { text.isBlank() && !attached }
    val enabled = !off && !blocked && uploaded && (call != null || attached || text.isNotBlank())
    val label = stringResource(if (call != null) Res.string.call_start else Res.string.chat_send)
    val scheme = MaterialTheme.colorScheme
    val style = MaterialTheme.typography.bodyMedium.copy(color = scheme.onSurface)
    val shape = PickleTheme.shapes.composer
    ComposerLayout(
        value = dictation?.field?.text ?: text,
        style = style,
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm)
            .testTag(COMPOSER_TAG)
            .background(PickleTheme.colors.surfaceRaised, shape)
            .border(if (blocked) PickleTheme.sizes.askBorder else PickleTheme.sizes.divider, if (blocked) scheme.error else scheme.outline, shape),
        leading = leading,
        field = {
            Box(contentAlignment = Alignment.CenterStart) {
                if (text.isEmpty()) Text(hint, style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant)
                val field = Modifier.fillMaxWidth().onFocusChanged { onFocus(it.isFocused) }.semantics {
                    contentDescription = hint
                    if (blocked) error(hint)
                }
                // 받아쓰기가 있으면 커서 자리를 알아야 한다.
                if (dictation != null) {
                    BasicTextField(dictation.field, dictation.onField, field, enabled = !off, textStyle = style, cursorBrush = SolidColor(scheme.primary), maxLines = maxLines)
                } else {
                    BasicTextField(text, onText, field, enabled = !off, textStyle = style, cursorBrush = SolidColor(scheme.primary), maxLines = maxLines)
                }
            }
        },
        trailing = {
            dictation?.mic?.invoke(!off)
            Box(
                Modifier
                    .size(PickleTheme.sizes.touchTarget)
                    .clickable(enabled = enabled, role = Role.Button) {
                        if (call != null) call() else {
                            onSend(text)
                            onText("")
                        }
                    }
                    .semantics { contentDescription = label },
                contentAlignment = Alignment.Center,
            ) {
                Box(
                    Modifier.size(PickleTheme.sizes.composerDisc).background(if (enabled) scheme.primary else scheme.surfaceContainer, PickleTheme.shapes.pill),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(painterResource(if (call != null) PickleIcons.Call else PickleIcons.Send), contentDescription = null, modifier = Modifier.size(PickleTheme.sizes.iconMd), tint = if (enabled) scheme.onPrimary else PickleTheme.colors.textOff)
                }
            }
        },
    )
}

/**
 * 채팅 입력칸의 배치. 글이 한 줄 배치의 글 폭에 들어가면 「앞 · 글 · 뒤」가 한 줄이고, 아니면 글이 위에서 칸 폭을 쓰고 버튼은 아래 줄이다.
 * 판정은 늘 한 줄 배치의 폭으로 해, 경계 길이에서 두 배치를 오가지 않는다. 자리만 옮기므로 글칸의 초점·커서·조합 중인 글자가 남는다.
 */
@Composable
private fun ComposerLayout(
    value: String,
    style: TextStyle,
    modifier: Modifier,
    leading: @Composable () -> Unit,
    field: @Composable () -> Unit,
    trailing: @Composable () -> Unit,
) {
    val measurer = rememberTextMeasurer()
    val side = PickleTheme.spacing.lg
    val top = PickleTheme.spacing.md
    // 큰 글씨는 안내 글이 두 줄이 될 수 있어 위아래를 넓힌다.
    val inset = if (isLargeText()) PickleTheme.spacing.md else PickleTheme.spacing.xs
    val row = PickleTheme.sizes.inputBarHeight
    // 커서가 글 끝에 설 자리.
    val caret = PickleTheme.spacing.xs
    Layout(listOf(leading, field, trailing), modifier) { (leads, fields, trails), constraints ->
        val before = leads.map { it.measure(Constraints()) }
        val after = trails.map { it.measure(Constraints()) }
        val width = constraints.maxWidth
        val start = before.sumOf { it.width }.takeIf { it > 0 } ?: side.roundToPx()
        val end = after.sumOf { it.width }
        val narrow = (width - start - end).coerceAtLeast(0)
        val wrapped = '\n' in value || measurer.measure(value, style, softWrap = false).size.width > narrow - caret.roundToPx()
        val body = fields.single().measure(Constraints.fixedWidth(if (wrapped) (width - side.roundToPx() * 2).coerceAtLeast(0) else narrow))
        val height = if (wrapped) top.roundToPx() + body.height + row.roundToPx() else maxOf(row.roundToPx(), body.height + inset.roundToPx() * 2)
        layout(width, height) {
            body.place(if (wrapped) side.roundToPx() else start, if (wrapped) top.roundToPx() else (height - body.height) / 2)
            // 버튼은 바닥에 붙는다.
            fun bottom(item: Int) = height - (row.roundToPx() + item) / 2
            var x = 0
            for (p in before) {
                p.place(x, bottom(p.height))
                x += p.width
            }
            x = width - end
            for (p in after) {
                p.place(x, bottom(p.height))
                x += p.width
            }
        }
    }
}

private fun hasOpenInputCard(state: ChatState): Boolean = state.items.any { it.isInputCard && it.isOpenCard(state) }

/** 말풍선의 최대 폭. 가로 화면처럼 넓으면 창 폭에 맞춰 넓힌다. */
@Composable
private fun bubbleWidth(): Dp {
    val window = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.width.toDp() }
    return (window * WIDE_BUBBLE).coerceAtLeast(PickleTheme.sizes.bubbleMaxWidth)
}

private const val WIDE_BUBBLE = 0.7f

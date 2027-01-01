package app.pickleclone.ui

import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListLayoutInfo
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatMemory
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.OlderHistory
import app.pickleclone.protocol.awaitingReply
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.chat_card_waiting
import app.pickleclone.ui.resources.chat_older_failed
import app.pickleclone.ui.resources.chat_older_loading
import app.pickleclone.ui.resources.chat_older_start
import app.pickleclone.ui.resources.connect_retry
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

const val OLDER_LOADING_TAG = "older-loading"
const val SKELETON_TAG = "chat-skeleton"
private const val START_KEY = "start"
private const val PHONE_SEEN_AFTER_MILLIS = 3_000L

/** 결과 말풍선으로 가라는 초점 값의 머리. */
internal const val RESULT_TARGET = "result:"

/** 말풍선 목록: 바닥에 붙기, 위로 올리면 앞의 대화 이어 받기, 화면 밖의 답할 카드 표시. */
@Composable
internal fun ChatList(
    state: ChatState,
    cards: CardsUi,
    onChoose: (String, String) -> Unit,
    onRetry: (String) -> Unit,
    focusCardId: String?,
    onCardFocused: () -> Unit,
    onLoadOlder: () -> Unit,
    modifier: Modifier,
    /** 말풍선 글 아래에 붙는 것(초대 링크·예약). */
    bubbleExtras: @Composable (ChatItem) -> Unit,
    memory: ChatMemory = object : ChatMemory {},
    /** 손가락으로 끌기 시작하면 부른다. 키보드를 내렸으면 true. */
    onDrag: () -> Boolean = { false },
) {
    val listState = rememberLazyListState()
    val scroll = remember(listState) { ListScroll(listState) }
    val waiting = state.awaitingReply
    val header = if (state.older == OlderHistory.Start) 1 else 0
    // 「답할 카드」를 눌러 가는 중인 카드.
    var jumpCard by remember { mutableStateOf<String?>(null) }
    var focusedKey by remember { mutableStateOf<String?>(null) }
    var positioned by remember { mutableStateOf(false) }
    val keyboard = remember(listState) { KeyboardDrop() }
    val drag by rememberUpdatedState(onDrag)
    LaunchedEffect(listState) {
        listState.interactionSource.interactions.collect {
            if (it is DragInteraction.Start) {
                val atEnd = !listState.canScrollForward
                if (drag() && atEnd) keyboard.fromEnd = true
            }
        }
    }

    fun indexOf(match: (ChatItem) -> Boolean) = state.items.indexOfFirst(match).takeIf { it >= 0 }?.plus(header)
    // 카드 상태까지 받은 뒤에 옮긴다(그 전에는 말풍선 높이가 없다).
    val target = jumpCard ?: focusCardId
    // `result:<cardId>` 는 그 작업 카드의 결과 말풍선이다.
    val resultOf = target?.takeIf { it.startsWith(RESULT_TARGET) }?.removePrefix(RESULT_TARGET)
    fun isTarget(item: ChatItem) = if (resultOf == null) item.cardId == target else (item.body["taskCardId"] as? JsonPrimitive)?.contentOrNull == resultOf
    val focusIndex = target?.takeIf { resultOf != null || it in state.cards }?.let { indexOf(::isTarget) }
    // 알림을 새로 누르면 앞서 누른 「답할 카드」 대신 그리로 간다.
    LaunchedEffect(focusCardId) { if (focusCardId != null) jumpCard = null }
    // 갈 카드가 불러온 범위 밖이면 나올 때까지 앞의 대화를 받는다. 못 받으면 「다시 시도」 뒤에 이어 간다.
    val missing = target != null && state.items.none(::isTarget)
    val seekOlder by rememberUpdatedState(onLoadOlder)
    LaunchedEffect(target, missing, state.older, state.items.firstOrNull()?.key) {
        if (!missing) return@LaunchedEffect
        if (state.older == OlderHistory.More) seekOlder()
        // 끝까지 받아도 없으면 그만둔다. 알림의 카드는 아직 안 온 새 것일 수 있어 남긴다.
        if (state.older == OlderHistory.Start) jumpCard = null
    }
    val openInputs = state.items.filter { it.isInputCard && it.isOpenCard(state) }.mapTo(HashSet()) { it.key }
    val last = state.items.lastOrNull()
    val asked = state.items.lastOrNull { !it.isInputCard && it.isDecisionCard(state) }
    // 통화 결과 말풍선. 물음 카드에 맞춰 둔 화면도 새 결과가 오면 바닥으로 간다.
    val result = state.items.lastOrNull { "fromCall" in it.body }?.seq
    StickToBottom(
        listState,
        scroll,
        focusIndex,
        Tail(last?.key, state.items.lastOrNull { !it.pending }?.key, waiting, state.items.lastOrNull { it.seq != null }?.seq, result),
        lastIsMine = last?.role == "user",
        openInputs = openInputs,
        focusedKey = focusedKey,
        asked = asked?.let { card -> indexOf { it.key == card.key }?.let { Asked(card.key, it, card.seq) } },
        onFocused = { if (jumpCard != null) jumpCard = null else onCardFocused() },
        onPositioned = { positioned = true },
        keyboard = keyboard,
    )

    // 화면 맨 위에 가장 오래된 말풍선이 보이면 앞의 것을 받는다. 앞에 붙은 뒤에는 읽던 말풍선이 그대로 맨 위라 다시 받지 않는다.
    val oldest by rememberUpdatedState(state.items.firstOrNull()?.key)
    val older by rememberUpdatedState(state.older)
    val loadOlder by rememberUpdatedState(onLoadOlder)
    LaunchedEffect(listState) {
        snapshotFlow { positioned && older == OlderHistory.More && listState.layoutInfo.visibleItemsInfo.firstOrNull()?.key == oldest }
            .collect { if (it) loadOlder() }
    }

    val open by rememberUpdatedState(state.items.filter { it.isOpenCard(state) && it.bundleRef in cards.bundles }.map { Triple(it.key, it.cardId!!, indexOf { o -> o.key == it.key } ?: 0) })
    // 아직 불러오지 않은 앞쪽의 답할 카드.
    val unloaded by rememberUpdatedState(state.openCards.filter { id -> state.isOpen(id) && state.items.none { it.cardId == id } })
    // 열린 카드가 모두 화면 밖이면 가장 늦은 것의 카드 id. second 는 위쪽인가.
    val away by remember {
        derivedStateOf {
            val info = listState.layoutInfo
            val visible = info.visibleItemsInfo.filter { it.size > 0 && it.offset < info.viewportEndOffset && it.offset + it.size > info.viewportStartOffset }
            if (!positioned || visible.isEmpty() || visible.any { v -> open.any { it.first == v.key } }) null
            else open.lastOrNull()?.let { it.second to (it.third < listState.firstVisibleItemIndex) } ?: unloaded.lastOrNull()?.let { it to true }
        }
    }
    val jump: (String) -> Unit = {
        jumpCard = it
        if (state.older == OlderHistory.Failed) onLoadOlder()
    }

    // 화면에 보인 작업의 끝 알림을 거둔다. 앞에 있을 때만 「본 것」이고, 다시 앞으로 올 때마다 다시 센다.
    val notifier = LocalNotifier.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val shown by rememberUpdatedState(state)
    ReportChatSeen(shown.items.lastOrNull { !it.pending }?.key)
    LaunchedEffect(listState, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            launch { snapshotFlow { if (positioned) seenTaskCards(shown, listState.layoutInfo) else emptySet() }.collect(notifier::cancelSeen) }
            // 결과 말풍선을 본 연습 전화의 알림도 거둔다. 홈으로 나가는 사이에 그려진 것은 본 것이 아니라 잠시 떠 있어야 센다.
            snapshotFlow { if (positioned) visibleItems(shown, listState.layoutInfo).mapNotNull { (it.body["fromCall"] as? JsonPrimitive)?.content } else emptyList() }
                .collectLatest { ids ->
                    delay(PHONE_SEEN_AFTER_MILLIS)
                    ids.forEach(notifier::seenPhone)
                }
        }
    }

    // 통화마다 첫 말풍선 위에 「통화 · N분」 머리를 단다.
    val calls = remember(state.items) { callHeads(state.items) }
    val now = rememberChatNow(state.items.lastOrNull { !it.pending }?.createdAt, state.clockOffsetMs)
    val days = remember(state.items) { dayMarks(state.items, thisYear()) }
    val unread = rememberUnread(state, listState, memory)

    Box(modifier) {
        LazyColumn(
            Modifier.fillMaxSize().nestedScroll(scroll.connection),
            state = listState,
            contentPadding = PaddingValues(start = PickleTheme.spacing.screenHorizontal, end = PickleTheme.spacing.screenHorizontal, top = PickleTheme.spacing.md, bottom = PickleTheme.spacing.lg),
            // 말이 적으면 입력칸 위에서부터 쌓는다.
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md, Alignment.Bottom),
        ) {
            if (header == 1) {
                item(key = START_KEY) {
                    Text(
                        stringResource(Res.string.chat_older_start),
                        modifier = Modifier.fillMaxWidth(),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center,
                    )
                }
            }
            items(state.items, key = { it.key }) { item ->
                Box(Modifier.onFocusChanged { if (it.hasFocus) focusedKey = item.key else if (focusedKey == item.key) focusedKey = null }) {
                    Column(verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                        CompositionLocalProvider(LocalListScroll provides scroll, LocalChatNow provides now) {
                            days[item.key]?.let { DaySeparator(it) }
                            if (item.key == unread) UnreadDivider()
                            if (item.key in calls) CallHead(calls[item.key])
                            MessageRow(item, state, cards, onChoose, onRetry, bubbleExtras)
                        }
                    }
                }
            }
            if (waiting) item(key = "typing") { TypingBubble() }
        }
        if (!state.loaded && state.items.isEmpty()) ChatSkeleton()
        Column(Modifier.align(Alignment.TopCenter), horizontalAlignment = Alignment.CenterHorizontally) {
            when (state.older) {
                OlderHistory.Loading -> OlderLoading()
                OlderHistory.Failed -> OlderFailed(onLoadOlder)
                else -> Unit
            }
            away?.takeIf { it.second }?.let { (id, _) -> WaitingCard(up = true) { jump(id) } }
        }
        away?.takeIf { !it.second }?.let { (id, _) ->
            Box(Modifier.align(Alignment.BottomCenter)) { WaitingCard(up = false) { jump(id) } }
        }
        if (away == null) JumpToLatest(listState, Modifier.align(Alignment.BottomEnd))
    }
}

/** 지금 화면에 결과가 보이는 작업의 카드 id: 끝난 작업 카드이거나 그 결과를 말한 말풍선. */
private fun visibleItems(state: ChatState, info: LazyListLayoutInfo): List<ChatItem> {
    val visible = info.visibleItemsInfo
        .filter { it.size > 0 && it.offset < info.viewportEndOffset && it.offset + it.size > info.viewportStartOffset }
        .mapTo(HashSet()) { it.key }
    return state.items.filter { it.key in visible }
}

private fun seenTaskCards(state: ChatState, info: LazyListLayoutInfo): Set<String> {
    return visibleItems(state, info).mapNotNullTo(HashSet()) { item ->
        (item.body["taskCardId"] as? JsonPrimitive)?.content
            // 피클끼리 대화 카드는 보면 그 알림을 거둔다.
            ?: item.cardId?.takeIf { id -> item.bundleRef?.startsWith("peer-") == true || ((state.cards[id]?.state as? JsonObject)?.get("status") as? JsonPrimitive)?.content in FINISHED }
    }
}

private val FINISHED = setOf("succeeded", "failed")

/** 대화를 받기 전의 말풍선 자리. */
@Composable
private fun ChatSkeleton() {
    val label = stringResource(Res.string.chat_older_loading)
    Column(
        Modifier.fillMaxSize().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.lg).testTag(SKELETON_TAG).semantics { contentDescription = label },
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md, Alignment.Bottom),
    ) {
        for ((width, mine) in SKELETON) {
            Box(
                Modifier
                    .align(if (mine) Alignment.End else Alignment.Start)
                    .fillMaxWidth(width)
                    .height(PickleTheme.sizes.touchTarget)
                    .background(if (mine) MaterialTheme.colorScheme.primaryContainer else PickleTheme.colors.bubbleAgent, PickleTheme.shapes.card),
            )
        }
    }
}

/** 화면 폭 대비 너비와 내 말인지. */
private val SKELETON = listOf(0.66f to false, 0.85f to false, 0.6f to true, 0.9f to false, 0.48f to true)

@Composable
private fun OlderLoading() {
    val label = stringResource(Res.string.chat_older_loading)
    Row(
        Modifier.padding(PickleTheme.spacing.sm).testTag(OLDER_LOADING_TAG).semantics(mergeDescendants = true) { contentDescription = label },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
    ) {
        CircularProgressIndicator(Modifier.size(PickleTheme.sizes.iconSm), strokeWidth = PickleTheme.sizes.progressStroke)
        Text(label, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun OlderFailed(onRetry: () -> Unit) {
    // 대화 위에 떠서 뒤의 말과 섞이지 않게 바탕색을 깐다.
    Row(
        Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.background).padding(horizontal = PickleTheme.spacing.screenHorizontal),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm, Alignment.CenterHorizontally),
    ) {
        Text(stringResource(Res.string.chat_older_failed), Modifier.weight(1f, fill = false), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        PickleButton(stringResource(Res.string.connect_retry), onRetry, kind = ButtonKind.Text)
    }
}

@Composable
private fun WaitingCard(up: Boolean, onClick: () -> Unit) {
    Surface(
        onClick = onClick,
        modifier = Modifier.padding(PickleTheme.spacing.sm).heightIn(min = PickleTheme.sizes.touchTarget).semantics { role = Role.Button },
        shape = PickleTheme.shapes.button,
        color = PickleTheme.colors.askBand,
        contentColor = PickleTheme.colors.onAskBand,
        border = BorderStroke(PickleTheme.sizes.buttonBorder, PickleTheme.colors.askLine),
        shadowElevation = PickleTheme.elevation.floating,
    ) {
        Row(Modifier.padding(horizontal = PickleTheme.spacing.lg, vertical = PickleTheme.spacing.md), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs)) {
            Text(stringResource(Res.string.chat_card_waiting), style = MaterialTheme.typography.labelLarge)
            Icon(painterResource(PickleIcons.ChevronRight), contentDescription = null, modifier = Modifier.size(PickleTheme.sizes.iconSm).rotate(if (up) -90f else 90f))
        }
    }
}

/** 새 말풍선이 붙었는지를 가르는 것. 앞에 지난 대화를 붙여도 바뀌지 않는다. */
private data class Tail(val last: String?, val lastSent: String?, val waiting: Boolean, val seq: Long?, val result: Long?)

/** 가장 늦은 답할 카드. */
private data class Asked(val key: String, val index: Int, val seq: Long?)

/**
 * 목록을 바닥에 붙여 둔다. 새 말풍선이 오면 바닥으로 가고, 바닥에 있던 동안 화면 높이(키보드)나
 * 마지막 항목 높이(카드 진행)가 바뀌어도 바닥을 지킨다. 사용자가 위로 올려 읽는 중이면 높이 변화로는 끌어내리지 않는다.
 * 열린 입력 카드([openInputs])의 칸에 포커스가 있거나 그 카드가 보이는 동안에는 새 말풍선이 와도 옮기지 않고,
 * 그 카드가 닫히면 다시 붙는다. 내가 말하면 늘 바닥으로 간다.
 * 새로 온 답할 카드([asked])는 바닥에 붙으면 윗부분이 밀려날 때 카드 처음(전화 확인 카드는 단추가 있는 끝)에 맞추고,
 * 답할 때까지 거기 둔다. 그 사이 통화 결과가 오면 바닥으로 간다. 뒤의 카드가 닫혀 다시 차례가 된 옛 카드로는 옮기지 않는다.
 * [focusIndex] 가 있으면 바닥 대신 그 항목으로 옮기고, 내가 말하거나 직접 스크롤하기 전에는 새 항목이 와도 끌어내리지 않는다.
 */
@Composable
private fun StickToBottom(
    listState: LazyListState,
    scroll: ListScroll,
    focusIndex: Int?,
    tail: Tail,
    lastIsMine: Boolean,
    openInputs: Set<String>,
    focusedKey: String?,
    asked: Asked?,
    onFocused: () -> Unit,
    onPositioned: () -> Unit,
    keyboard: KeyboardDrop,
) {
    val focus by rememberUpdatedState(focusIndex)
    val end by rememberUpdatedState(tail)
    val mineLast by rememberUpdatedState(lastIsMine)
    val inputs by rememberUpdatedState(openInputs)
    val typingIn by rememberUpdatedState(focusedKey)
    val askedNow by rememberUpdatedState(asked)
    val focused by rememberUpdatedState(onFocused)
    val positioned by rememberUpdatedState(onPositioned)
    LaunchedEffect(listState) {
        var held = false
        // 비웠다는 소식이 화면에 반영되기 전의 같은 요청은 다시 다루지 않는다.
        var handled: Int? = null
        var stick = true
        var seen: Tail? = null
        var wasScrolling = false
        // 직전에 보고 있거나 넣고 있던 입력 카드와, 그 때문에 따라가지 않은 카드.
        var watching = emptySet<String>()
        var parked = emptySet<String>()
        // 새로 온 답할 카드(pinned 는 아직 밀려나지 않은 것, holding 은 처음에 맞춰 둔 것).
        var seenAsked: String? = null
        var newestAsked = Long.MIN_VALUE
        var pinned: String? = null
        var holding: String? = null
        snapshotFlow {
            val info = listState.layoutInfo
            val watched = info.visibleItemsInfo
                .filter { item ->
                    val shown = minOf(item.offset + item.size, info.viewportEndOffset) - maxOf(item.offset, info.viewportStartOffset)
                    item.key in inputs && item.size > 0 && shown * 2 >= minOf(item.size, info.viewportSize.height)
                }
                .mapNotNullTo(HashSet()) { it.key as? String }
            typingIn?.takeIf { it in inputs }?.let { watched += it }
            BottomShape(info.totalItemsCount, info.viewportSize.height, info.visibleItemsInfo.lastOrNull()?.size, listState.isScrollInProgress, listState.canScrollForward, focus, end, inputs, watched, askedNow)
        }.collect { now ->
            if (now.scrolling) { wasScrolling = true; return@collect }
            // 스크롤을 놓은 자리가 바닥이 아니면(위로 올려 읽는 중) 붙어 있기를 멈춘다.
            if (wasScrolling) { wasScrolling = false; held = false; parked = emptySet(); stick = !listState.canScrollForward || (keyboard.fromEnd && listState.lastVisible()); keyboard.fromEnd = false; pinned = null; holding = null }
            if (now.asked?.key != seenAsked) {
                seenAsked = now.asked?.key
                val seq = now.asked?.seq ?: Long.MIN_VALUE
                // 들어올 때 이미 있던 카드는 옮기지 않는다.
                if (seq > newestAsked) {
                    newestAsked = seq
                    if (seen != null) pinned = seenAsked
                }
            }
            if (holding != null && holding != seenAsked) {
                holding = null
                held = false
                stick = parked.isEmpty()
            }
            val before = watching
            watching = now.watched
            val target = now.focus
            if (target == null) handled = null
            if (target != null && target != handled && target < now.count) {
                handled = target
                scroll.byApp { listState.scrollToItem(target) }
                held = listState.canScrollForward
                stick = !held
                parked = emptySet()
                pinned = null
                holding = null
                seen = now.tail
                focused()
                positioned()
                return@collect
            }
            if (now.tail != seen) {
                val spoke = mineLast && now.tail.last != seen?.last
                val result = now.tail.result
                val shownSeq = seen?.seq
                if (result != null && shownSeq != null && result > shownSeq) { held = false; pinned = null; holding = null }
                seen = now.tail
                if (mineLast) held = false
                if (spoke) { pinned = null; holding = null }
                parked = if (spoke) emptySet() else parked + before.filter { it in now.open }
                stick = !held && parked.isEmpty()
            }
            if (parked.isNotEmpty() && parked.none { it in now.open }) {
                parked = emptySet()
                stick = !held
            }
            if (now.count == 0) return@collect
            // 넣고 있는 카드가 화면보다 크면 바닥으로 당기지 않는다: 당기면 누른 칸이 머리글 뒤로 간다. 칸은 포커스가 보이게 둔다.
            if (stick && !overflows(listState, typingIn?.takeIf { it in inputs })) {
                // 한 번에 못 닿으면(아래 항목이 아직 어림 높이로 재어졌던 경우) 다음 프레임에 실제 높이로 다시 맞춘다(S15).
                for (pass in 0 until MAX_STICK_PASSES) {
                    scroll.byApp { scrollToEnd(listState, listState.layoutInfo.totalItemsCount - 1) }
                    if (!listState.canScrollForward) break
                    withFrameNanos { }
                }
                val card = now.asked?.takeIf { it.key == pinned }
                if (card != null) {
                    val info = listState.layoutInfo
                    val top = info.visibleItemsInfo.firstOrNull { it.key == card.key }?.offset
                    if (top == null || top < info.viewportStartOffset) {
                        scroll.byApp {
                            listState.scrollToItem(card.index)
                            // 화면보다 큰 카드는 아래쪽 단추까지 입력칸 위에 보이게 끝을 맞춘다(명세 21 §16.1).
                            val shown = listState.layoutInfo
                            val size = shown.visibleItemsInfo.firstOrNull { it.key == card.key }?.size
                            if (size != null) listState.scrollToItem(card.index, (size - (shown.viewportEndOffset - shown.afterContentPadding)).coerceAtLeast(0))
                        }
                        holding = card.key
                        pinned = null
                        held = true
                        stick = false
                    }
                }
            }
            positioned()
        }
    }
}

/** [key] 카드의 처음부터 목록 끝까지가 화면에 다 담기지 않는다. */
private fun overflows(listState: LazyListState, key: String?): Boolean {
    if (key == null) return false
    val info = listState.layoutInfo
    val card = info.visibleItemsInfo.firstOrNull { it.key == key } ?: return false
    val below = info.visibleItemsInfo.filter { it.index >= card.index }.sumOf { it.size }
    return below > info.viewportEndOffset - info.viewportStartOffset - info.afterContentPadding
}

/** 바닥에서 끌어 키보드를 내렸다. 마지막 말이 아직 보이면 다시 바닥에 붙어 가리지 않게 한다. */
private class KeyboardDrop {
    var fromEnd = false
}

private fun LazyListState.lastVisible() = layoutInfo.visibleItemsInfo.lastOrNull()?.index == layoutInfo.totalItemsCount - 1

private const val MAX_STICK_PASSES = 4

/** 마지막 항목의 아래 끝을 화면 아래 끝에 맞춘다. 넘치는 offset 은 LazyColumn 이 끝에서 되돌린다. */
private suspend fun scrollToEnd(listState: LazyListState, last: Int) {
    if (!listState.canScrollForward) return
    listState.scrollToItem(last)
    val size = listState.layoutInfo.visibleItemsInfo.lastOrNull { it.index == last }?.size ?: return
    if (listState.canScrollForward) listState.scrollToItem(last, size)
}

// canScrollForward 도 모양에 넣는다: 바닥으로 간 뒤 위쪽 항목(md 말풍선)이 실제 높이로 다시 재어져 바닥에서 밀려나도 다시 붙인다(S15).
private data class BottomShape(
    val count: Int,
    val viewport: Int,
    val lastSize: Int?,
    val scrolling: Boolean,
    val canScrollForward: Boolean,
    val focus: Int?,
    val tail: Tail,
    val open: Set<String>,
    val watched: Set<String>,
    val asked: Asked?,
)

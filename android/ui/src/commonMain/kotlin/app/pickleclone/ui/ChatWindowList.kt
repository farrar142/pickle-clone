package app.pickleclone.ui

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.ChatWindow
import app.pickleclone.protocol.WindowFailure
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.search_window_failed
import app.pickleclone.ui.resources.search_window_gone
import app.pickleclone.ui.resources.search_window_latest
import app.pickleclone.ui.resources.search_window_new
import app.pickleclone.ui.resources.search_window_retry
import kotlinx.coroutines.flow.first
import org.jetbrains.compose.resources.stringResource

/** 옛 구간에서 할 수 있는 것. */
data class ChatWindowActions(
    val onOpen: (Long) -> Unit = {},
    val onOlder: () -> Unit = {},
    val onNewer: () -> Unit = {},
    val onClose: () -> Unit = {},
)

const val FOUND_BUBBLE_TAG = "found-bubble"


/** 끝에서 이만큼 안이 보이면 이어 받는다. */
private const val PREFETCH = 2

/** 찾아간 구간. 처음에 그 말풍선으로 가 강조하고, 위아래로 넘기면 이어 받는다. */
@Composable
internal fun ChatWindowList(
    state: ChatState,
    window: ChatWindow,
    cards: CardsUi,
    onChoose: (String, String) -> Unit,
    onRetry: (String) -> Unit,
    actions: ChatWindowActions,
    modifier: Modifier,
    bubbleExtras: @Composable (ChatItem) -> Unit,
) {
    val listState = rememberLazyListState()
    var highlighted by remember(window.focus) { mutableStateOf<Long?>(window.focus) }
    var positioned by remember(window.focus) { mutableStateOf(false) }
    LaunchedEffect(window.focus) {
        val index = window.items.indexOfFirst { it.seq == window.focus }
        if (index >= 0) listState.scrollToItem(index)
        positioned = true
    }
    // 찾아간 말은 손으로 넘기기 전까지 강조해 둔다.
    LaunchedEffect(listState, window.focus) {
        listState.interactionSource.interactions.first { it is DragInteraction.Start }
        highlighted = null
    }
    val current by rememberUpdatedState(window)
    val act by rememberUpdatedState(actions)
    // 받는 중이 아니게 될 때마다 다시 본다. 실패했으면 다시 넘기기 전에는 받지 않는다.
    LaunchedEffect(listState) {
        snapshotFlow {
            val visible = listState.layoutInfo.visibleItemsInfo
            val ready = positioned && !current.loading && (current.failure == null || listState.isScrollInProgress)
            val older = ready && current.hasOlder && (visible.firstOrNull()?.index ?: Int.MAX_VALUE) <= PREFETCH
            val newer = ready && current.hasNewer && (visible.lastOrNull()?.index ?: -1) >= current.items.lastIndex - PREFETCH
            older to newer
        }.collect { (older, newer) ->
            if (older) act.onOlder() else if (newer) act.onNewer()
        }
    }
    // 단추는 목록 아래에 따로 둔다. 글을 덮지 않는다.
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.weight(1f).fillMaxWidth()) {
        val now = rememberChatNow(window.items.lastOrNull()?.createdAt, state.clockOffsetMs)
        val days = remember(window.items) { dayMarks(window.items, thisYear()) }
        LazyColumn(
            Modifier.fillMaxSize(),
            state = listState,
            contentPadding = PaddingValues(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        ) {
            items(window.items, key = { it.key }) { item ->
                Column(verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                CompositionLocalProvider(LocalChatNow provides now) {
                days[item.key]?.let { DaySeparator(it) }
                val found = item.seq == highlighted
                Box(
                    if (found) Modifier.fillMaxWidth().testTag(FOUND_BUBBLE_TAG).border(PickleTheme.sizes.askBorder, MaterialTheme.colorScheme.primary, PickleTheme.shapes.card).padding(PickleTheme.spacing.xs)
                    else Modifier.fillMaxWidth(),
                ) {
                    MessageRow(item, state, cards, onChoose, onRetry, bubbleExtras)
                }
                }
                }
            }
        }
        if (window.loading) Progress(Modifier.align(Alignment.TopCenter).padding(PickleTheme.spacing.sm), small = true)
        }
        val newWords = state.items.any { (it.seq ?: 0) > window.latest }
        Column(Modifier.padding(PickleTheme.spacing.sm), horizontalAlignment = Alignment.CenterHorizontally) {
            if (window.failure != null) {
                PickleButton(stringResource(Res.string.search_window_retry), { if (window.hasOlder && listState.firstVisibleItemIndex <= PREFETCH) actions.onOlder() else actions.onNewer() }, kind = ButtonKind.Outline)
            }
            PickleButton(stringResource(if (newWords) Res.string.search_window_new else Res.string.search_window_latest), actions.onClose, kind = ButtonKind.Outline)
        }
    }
}

/** 구간을 받는 동안의 진행 표시와, 못 받았을 때의 알림. */
@Composable
internal fun WindowOpening(window: ChatWindow, onClose: () -> Unit) {
    val failure = window.failure
    if (failure == null) {
        Box(Modifier.fillMaxSize(), Alignment.Center) { Progress() }
        return
    }
    PickleConfirmDialog(
        title = stringResource(if (failure == WindowFailure.Gone) Res.string.search_window_gone else Res.string.search_window_failed),
        confirm = null,
        onConfirm = {},
        onDismiss = onClose,
    )
}

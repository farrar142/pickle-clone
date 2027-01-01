package app.pickleclone.ui

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ChatMemory
import app.pickleclone.protocol.ChatState
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.jump_latest
import app.pickleclone.ui.resources.unread_divider
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/**
 * 읽지 않은 말의 첫 말풍선 key. 채팅에 들어왔을 때, 위로 올려 보는 사이 새 말이 왔을 때, 앱을 떠났다 온 뒤의 말에 긋는다.
 * 바닥을 보고 있으면 본 자리를 기기에 적는다.
 */
@Composable
internal fun rememberUnread(state: ChatState, list: LazyListState, memory: ChatMemory): String? {
    val latest = state.items.lastOrNull { it.seq != null }?.seq ?: 0
    val current by rememberUpdatedState(latest)
    var after by remember { mutableStateOf<Long?>(null) }
    var seen by remember { mutableStateOf<Long?>(null) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(state.loaded, latest) {
        if (!state.loaded || latest == 0L) return@LaunchedEffect
        val before = seen
        if (before == null) {
            val read = memory.readSeq()
            if (read in 1 until latest) after = read
        } else if (after == null && latest > before && list.canScrollForward) {
            after = before
        }
        seen = latest
        if (!list.canScrollForward) memory.saveReadSeq(latest)
    }
    // 내가 말을 보내면 구분선을 거둔다.
    val sending = state.items.lastOrNull()?.takeIf { it.role == "user" && it.pending }?.key
    LaunchedEffect(sending) { if (sending != null) after = null }
    LaunchedEffect(list, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            try {
                snapshotFlow { !list.canScrollForward }.collect { atEnd -> if (atEnd && current > 0) memory.saveReadSeq(current) }
            } finally {
                if (current > 0) after = current
            }
        }
    }
    val from = after ?: return null
    return remember(state.items, from) { state.items.firstOrNull { it.role != "user" && (it.seq ?: 0) > from }?.key }
}

@Composable
internal fun UnreadDivider() {
    Text(
        stringResource(Res.string.unread_divider),
        Modifier.fillMaxWidth().padding(vertical = PickleTheme.spacing.xs).semantics { heading() },
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.primary,
        textAlign = TextAlign.Center,
    )
}

/** 위로 올려 보는 동안의 「최신 메시지로」. */
@Composable
internal fun JumpToLatest(list: LazyListState, modifier: Modifier) {
    val away by remember(list) {
        derivedStateOf {
            val info = list.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull()
            last != null && last.index < info.totalItemsCount - 1
        }
    }
    if (!away) return
    val scope = rememberCoroutineScope()
    Surface(
        onClick = { scope.launch { list.animateScrollToItem(list.layoutInfo.totalItemsCount - 1, Int.MAX_VALUE / 2) } },
        modifier = modifier.padding(PickleTheme.spacing.sm).heightIn(min = PickleTheme.sizes.touchTarget).semantics { role = Role.Button },
        shape = PickleTheme.shapes.button,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
    ) {
        Text(stringResource(Res.string.jump_latest), Modifier.padding(horizontal = PickleTheme.spacing.lg, vertical = PickleTheme.spacing.md), style = MaterialTheme.typography.labelLarge)
    }
}

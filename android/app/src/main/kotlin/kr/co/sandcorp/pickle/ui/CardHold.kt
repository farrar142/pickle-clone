package kr.co.sandcorp.pickle.ui

import androidx.compose.foundation.gestures.ScrollableState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import kotlinx.coroutines.delay
import kotlin.math.roundToInt

/** 카드가 새로 나타나거나 저절로 옮겨진 뒤 단추를 받지 않는 시간. */
internal const val CARD_HOLD_MS = 700L

/** 목록이 움직인 것이 사용자 손인지 가린다. 앱이 옮기는 것은 [byApp] 안에서 한다. */
internal class ListScroll(private val list: ScrollableState) {
    /** 사용자가 목록을 움직인 횟수. */
    var stamp by mutableIntStateOf(0)
        private set
    private var byApp = false

    val byUserNow: Boolean get() = !byApp && list.isScrollInProgress

    suspend fun <T> byApp(move: suspend () -> T): T {
        byApp = true
        try {
            return move()
        } finally {
            byApp = false
        }
    }

    val connection = object : NestedScrollConnection {
        override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
            if (consumed.y != 0f) stamp++
            return Offset.Zero
        }
    }
}

internal val LocalListScroll = compositionLocalOf<ListScroll?> { null }

/** 카드 단추가 지금 누름을 받는가. 카드 밖(설정 화면 등)은 늘 받는다. */
internal val LocalCardArmed = compositionLocalOf<() -> Boolean> { { true } }

/** 카드 하나의 자리를 지켜보다가, 사용자가 스크롤하지 않았는데 나타나거나 옮겨지면 잠깐 단추를 거둔다. */
internal class CardHold(private val scroll: ListScroll?, private val holds: Boolean) {
    private var top: Int? = null
    private var height = 0
    private var seenStamp = scroll?.stamp
    private var held by mutableStateOf(holds)
    private var heldStamp by mutableStateOf(scroll?.stamp)

    /** 거둘 때마다 늘어 시간을 새로 잰다. */
    var moves by mutableIntStateOf(0)
        private set

    val armed: Boolean get() = !held || scroll?.stamp != heldStamp

    private fun placed(newTop: Int, newHeight: Int) {
        val byUser = scroll != null && (scroll.byUserNow || scroll.stamp != seenStamp)
        seenStamp = scroll?.stamp
        if (newTop == top && newHeight == height) return
        top = newTop
        height = newHeight
        if (byUser || !holds) {
            held = false
        } else {
            held = true
            heldStamp = scroll?.stamp
            moves++
        }
    }

    fun release() {
        held = false
    }

    val modifier = Modifier.onGloballyPositioned { placed(it.positionInWindow().y.roundToInt(), it.size.height) }
}

@Composable
internal fun rememberCardHold(millis: Long): CardHold {
    val scroll = LocalListScroll.current
    val hold = remember(scroll, millis) { CardHold(scroll, millis > 0) }
    LaunchedEffect(hold, hold.moves) {
        delay(millis)
        hold.release()
    }
    return hold
}

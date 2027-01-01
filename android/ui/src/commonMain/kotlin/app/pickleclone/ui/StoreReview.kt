package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.staticCompositionLocalOf
import app.pickleclone.call.CallNotice
import app.pickleclone.call.CallPhase
import app.pickleclone.call.CallUi
import app.pickleclone.ui.call.CallEntry
import kotlin.time.Clock

internal val LocalStoreReview = staticCompositionLocalOf<StoreReview?> { null }

private const val CALL = "review.call"
private const val ASKED_AT = "review.at"
private const val ASKED_VERSION = "review.version"

/** 평가를 다시 요청하기까지의 간격. */
internal const val REVIEW_INTERVAL_MS = 120L * 24 * 60 * 60 * 1000

/** 이보다 짧게 이어진 통화 뒤에는 요청하지 않는다. */
internal const val REVIEW_MIN_CALL_MS = 10_000L

/** 끝까지 한 통화의 끝. 그 밖의 까닭(연결 실패·끊김·전화 등)은 요청하지 않는다. */
private val NORMAL_ENDS = setOf(null, CallNotice.Ended, CallNotice.Silence, CallNotice.MaxLength)

/**
 * 앱 장터의 평가 창. [show] 는 창을 요청할 뿐이고 뜨는지는 휴대폰이 정한다.
 * 같은 통화로 두 번 판단하지 않고, 같은 앱 판에서는 한 번만, 판이 바뀌어도 [REVIEW_INTERVAL_MS] 가 지나야 요청한다.
 */
class StoreReview(
    private val store: DisplayStore,
    private val now: () -> Long = { Clock.System.now().toEpochMilliseconds() },
    private val show: () -> Unit,
) {
    fun callEnded(call: String, appVersion: String) {
        if (store.get(CALL) == call) return
        store.put(CALL, call)
        if (store.get(ASKED_VERSION) == appVersion) return
        val at = now()
        val last = store.get(ASKED_AT)?.toLongOrNull()
        if (last != null && at - last < REVIEW_INTERVAL_MS) return
        store.put(ASKED_AT, at.toString())
        store.put(ASKED_VERSION, appVersion)
        show()
    }
}

/** 통화가 정상으로 끝나 채팅으로 돌아오면 한 번 판단한다. [enabled] 는 서버가 켰는가. */
@Composable
fun ReviewAfterCall(entry: CallEntry, review: StoreReview, appVersion: String, enabled: suspend () -> Boolean) {
    LaunchedEffect(entry, review) {
        var live: CallUi? = null
        var lasted = 0L
        entry.calls.state.collect { ui ->
            val since = ui?.activeSince
            if (ui != null) {
                if (since != null) {
                    // 끝난 뒤의 안내가 떠 있는 시간은 통화 시간이 아니다.
                    if (ui.phase != CallPhase.Ended) lasted = 0L else if (lasted == 0L) lasted = entry.now() - since
                    live = ui
                }
                return@collect
            }
            val call = live ?: return@collect
            live = null
            val from = call.activeSince ?: return@collect
            val length = if (lasted > 0L) lasted else entry.now() - from
            if (call.notice in NORMAL_ENDS && length >= REVIEW_MIN_CALL_MS && enabled()) review.callEnded(from.toString(), appVersion)
        }
    }
}

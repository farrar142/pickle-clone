package app.pickleclone.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf

/** 뒤로 간 지 이만큼 지나면 잠근다(명세 18 §6). */
const val LOCK_AFTER_MS = 60_000L

private const val APP_LOCK = "app_lock"
private const val HIDE_SCREEN = "hide_screen"
private const val HIDE_NOTIFICATIONS = "hide_notifications"
private const val ON = "1"
private const val OFF = "0"

/**
 * 앱 잠금과 화면 가리기의 기기 설정과 지금 잠겼는지. 앱에 하나만 둔다: 새 프로세스는 늘 잠겨 있다.
 * 설정 변경으로 화면을 다시 만들 때는 [leave] 를 부르지 않는다. [now] 는 잠든 시간도 세는 시계여야 한다.
 */
class AppLock(private val store: DisplayStore, private val now: () -> Long = { elapsedMillis() }) {
    var enabled by mutableStateOf(store.get(APP_LOCK) == ON)
        private set
    var hideScreen by mutableStateOf(store.get(HIDE_SCREEN) == ON)
        private set
    /** 알림에 내용을 싣지 않는다(앱 잠금과 따로). */
    var hideNotifications by mutableStateOf(store.get(HIDE_NOTIFICATIONS) == ON)
        private set
    var locked by mutableStateOf(enabled)
        private set

    /** 통화·직접 조작이 앞에 있는가. 있으면 돌아와도 잠그지 않는다. */
    var busy: () -> Boolean = { false }

    /** 잠금을 켠 때. 이미 떠 있는 알림의 내용을 거둔다. */
    var onEnabled: () -> Unit = {}

    private var leftAt: Long? = null
    private val pending = mutableListOf<() -> Unit>()

    /** 잠금 화면에서 앱을 나갔다. */
    var onLeaveLocked: () -> Unit = {}

    fun leave() {
        if (locked) onLeaveLocked()
        leftAt = now()
    }

    fun comeBack() {
        val left = leftAt ?: return
        leftAt = null
        if (enabled && !busy() && now() - left >= LOCK_AFTER_MS) locked = true
    }

    /** 알림·링크가 여는 화면. 잠겨 있으면 받아 두고 [unlock] 뒤에 연다. */
    fun afterUnlock(open: () -> Unit) {
        // 화면이 앞으로 왔다는 알림보다 링크가 먼저 올 수 있다.
        comeBack()
        if (locked) pending += open else open()
    }

    fun unlock() {
        locked = false
        leftAt = null
        val waiting = pending.toList()
        pending.clear()
        waiting.forEach { it() }
    }

    fun chooseEnabled(on: Boolean) {
        enabled = on
        store.put(APP_LOCK, if (on) ON else OFF)
        if (on) onEnabled() else unlock()
    }

    fun chooseHideNotifications(on: Boolean) {
        hideNotifications = on
        store.put(HIDE_NOTIFICATIONS, if (on) ON else OFF)
        // 이미 떠 있는 알림의 내용도 거둔다.
        if (on) onEnabled()
    }

    fun chooseHideScreen(on: Boolean) {
        hideScreen = on
        store.put(HIDE_SCREEN, if (on) ON else OFF)
    }

    /** 로그아웃. 받아 둔 화면은 버린다. */
    fun clear() {
        pending.clear()
        chooseHideScreen(false)
        chooseHideNotifications(false)
        chooseEnabled(false)
    }
}

val LocalAppLock = staticCompositionLocalOf<AppLock?> { null }

package app.pickleclone.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import kotlin.time.Clock

/** 뒤로 간 지 이만큼 지나면 잠근다(명세 18 §6). */
const val LOCK_AFTER_MS = 60_000L

private const val APP_LOCK = "app_lock"
private const val HIDE_SCREEN = "hide_screen"
private const val HIDE_NOTIFICATIONS = "hide_notifications"
private const val ON = "1"
private const val OFF = "0"
private const val CHECKED_AT = "unlock_checked_at"
private const val DAY_MS = 86_400_000L
private const val CHECK_DAYS = "unlock_check_days"
private const val SCREEN_LOCK_REQUIRED = "screen_lock_required"
private const val DEFAULT_CHECK_DAYS = 30

/**
 * 앱 잠금과 화면 가리기의 기기 설정과 지금 잠겼는지. 앱에 하나만 둔다: 새 프로세스는 늘 잠겨 있다.
 * 설정 변경으로 화면을 다시 만들 때는 [leave] 를 부르지 않는다. [now] 는 잠든 시간도 세는 시계여야 한다.
 */
class AppLock(
    private val store: DisplayStore,
    /** 본인 확인 주기는 휴대폰을 다시 켜도 이어져야 해서 벽시계로 잰다. */
    private val wall: () -> Long = { Clock.System.now().toEpochMilliseconds() },
    private val now: () -> Long = { elapsedMillis() },
) {
    var enabled by mutableStateOf(store.get(APP_LOCK) == ON)
        private set
    var hideScreen by mutableStateOf(store.get(HIDE_SCREEN) == ON)
        private set
    /** 알림에 내용을 싣지 않는다(앱 잠금과 따로). */
    var hideNotifications by mutableStateOf(store.get(HIDE_NOTIFICATIONS) == ON)
        private set
    private var appLocked by mutableStateOf(enabled)

    /** 본인 확인 주기(명세 21 §16.26)가 지났다. */
    var checkDue by mutableStateOf(overdue())
        private set

    /** 지킬 것이 있는데 휴대폰에 화면 잠금이 없다. */
    var needsScreenLock by mutableStateOf(false)
        private set

    val locked: Boolean get() = appLocked || checkDue || needsScreenLock

    /** 앱 잠금(1분)으로 잠겼는가. */
    val appLockLocked: Boolean get() = appLocked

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
        if (busy()) return
        if (enabled && now() - left >= LOCK_AFTER_MS) appLocked = true
        if (overdue()) checkDue = true
    }

    /** 알림·링크가 여는 화면. 잠겨 있으면 받아 두고 [unlock] 뒤에 연다. */
    fun afterUnlock(open: () -> Unit) {
        // 화면이 앞으로 왔다는 알림보다 링크가 먼저 올 수 있다.
        comeBack()
        if (locked) pending += open else open()
    }

    private fun overdue(): Boolean {
        val last = store.get(CHECKED_AT)?.toLongOrNull() ?: return false
        val days = store.get(CHECK_DAYS)?.toIntOrNull() ?: DEFAULT_CHECK_DAYS
        // 시계를 뒤로 돌려 놓았으면 다시 확인한다.
        return wall() - last !in 0..<days * DAY_MS
    }

    private fun checked() = store.put(CHECKED_AT, wall().toString())

    /** 서버가 정한 값. 오프라인에서 새로 떠도 지키도록 남긴다. */
    fun require(days: Int, screenLock: Boolean) {
        store.put(CHECK_DAYS, days.toString())
        store.put(SCREEN_LOCK_REQUIRED, if (screenLock) ON else OFF)
    }

    /** 앞에 올 때. [secure] 는 휴대폰에 화면 잠금이 걸려 있는가. */
    fun look(secure: Boolean) {
        // 처음 보면 지금부터 센다.
        if (store.get(CHECKED_AT)?.toLongOrNull() == null) checked()
        needsScreenLock = !secure && store.get(SCREEN_LOCK_REQUIRED) == ON
        checkDue = secure && !busy() && overdue()
        release()
    }

    fun unlock() {
        checked()
        appLocked = false
        checkDue = false
        leftAt = null
        release()
    }

    private fun release() {
        if (locked) return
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
        needsScreenLock = false
        chooseEnabled(false)
        store.put(CHECKED_AT, "")
        store.put(CHECK_DAYS, "")
        store.put(SCREEN_LOCK_REQUIRED, "")
    }
}

val LocalAppLock = staticCompositionLocalOf<AppLock?> { null }

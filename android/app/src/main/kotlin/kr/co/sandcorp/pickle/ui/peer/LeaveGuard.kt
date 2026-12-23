package kr.co.sandcorp.pickle.ui.peer

import androidx.compose.runtime.staticCompositionLocalOf

/** 저장할 것이 남은 화면이 [check] 를 걸면, 그 화면을 떠나는 길은 모두 먼저 물어본다. */
class LeaveGuard {
    var check: ((proceed: () -> Unit) -> Unit)? = null

    fun tryLeave(proceed: () -> Unit) {
        check?.invoke(proceed) ?: proceed()
    }
}

val LocalLeaveGuard = staticCompositionLocalOf { LeaveGuard() }

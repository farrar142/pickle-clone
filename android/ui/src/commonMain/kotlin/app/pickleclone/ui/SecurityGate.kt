package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.lifecycle.compose.LifecycleResumeEffect
import app.pickleclone.protocol.AccountSecurity
import kotlinx.coroutines.launch

/** 본인 확인 설정(명세 21 §16.26)을 받아 잠금에 건다. 못 받으면 알던 대로 둔다. */
@Composable
fun SecurityPolicy(lock: AppLock?, load: suspend () -> AccountSecurity?) {
    if (lock == null) return
    val secure = LocalDeviceUnlock.current.secureCheck()
    val scope = rememberCoroutineScope()
    LifecycleResumeEffect(lock) {
        val reading = scope.launch {
            load()?.let {
                lock.require(it.unlockCheckDays, it.screenLockRequired)
                lock.look(secure())
            }
        }
        onPauseOrDispose { reading.cancel() }
    }
}

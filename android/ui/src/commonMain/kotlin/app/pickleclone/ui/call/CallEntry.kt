package app.pickleclone.ui.call

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import app.pickleclone.ui.elapsedMillis
import app.pickleclone.call.CallController
import app.pickleclone.call.PhoneCallController
import app.pickleclone.protocol.CallAvailability

/** 통화를 여는 자리가 쓰는 것. [availability] 는 서버에 닿지 못하면 null. */
class CallEntry(
    val calls: CallController,
    /** 통화 시간을 세는 시계([CallController] 의 것과 같아야 한다). */
    val now: () -> Long = { elapsedMillis() },
    /** 받는 연습 전화. */
    val phone: PhoneCallController? = null,
    val availability: suspend () -> CallAvailability?,
)

/** null 이면 통화가 없는 앱이다. */
val LocalCall = compositionLocalOf<CallEntry?> { null }

/** 서버에 통화가 켜져 있는가. 앞에 올 때와 다시 이어졌을 때([online]) 묻고, 못 물으면 아는 값을 둔다. */
@Composable
fun rememberCallsEnabled(online: Boolean): Boolean {
    val entry = LocalCall.current ?: return false
    var enabled by rememberSaveable { mutableStateOf(false) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(entry, online, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { entry.availability()?.let { enabled = it.enabled } }
    }
    return enabled
}


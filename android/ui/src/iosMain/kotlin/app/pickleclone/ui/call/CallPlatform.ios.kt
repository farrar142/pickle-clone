package app.pickleclone.ui.call

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import app.pickleclone.call.MicrophonePermission
import kotlinx.coroutines.launch
import platform.Foundation.NSURL
import platform.UIKit.UIApplication
import platform.UIKit.UIApplicationOpenSettingsURLString

@Composable
actual fun rememberStartCall(): ((String) -> Unit)? {
    val entry = LocalCall.current ?: return null
    var name by rememberSaveable { mutableStateOf("") }
    // 아이폰은 거절한 뒤에는 묻지 않고 바로 거절로 답한다.
    val mic = rememberMicAccess { granted, blocked -> if (granted) entry.calls.start(name) else entry.calls.permissionDenied(name, blocked) }
    return { pickleName ->
        name = pickleName
        if (mic.granted()) entry.calls.start(pickleName) else mic.request()
    }
}

@Composable
actual fun rememberMicAccess(onResult: (granted: Boolean, blocked: Boolean) -> Unit): MicAccess {
    val scope = rememberCoroutineScope()
    val result by rememberUpdatedState(onResult)
    return object : MicAccess {
        override fun granted() = MicrophonePermission.isGranted()

        override fun request() {
            scope.launch {
                val granted = MicrophonePermission.request()
                result(granted, !granted)
            }
        }

        override fun openSettings() {
            val url = NSURL.URLWithString(UIApplicationOpenSettingsURLString) ?: return
            UIApplication.sharedApplication.openURL(url, emptyMap<Any?, Any>(), null)
        }
    }
}

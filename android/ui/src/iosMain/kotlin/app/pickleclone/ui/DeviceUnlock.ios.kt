package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import app.pickleclone.storage.DeviceLock

/** Face ID·Touch ID 또는 암호. 화면 잠금이 없는 기기는 안드로이드와 같이 통과한다. 화면을 벗어나면 창을 거둔다. */
internal actual val platformDeviceUnlock: DeviceUnlock = object : DeviceUnlock {
    @Composable
    override fun secureCheck(): () -> Boolean = DeviceLock::isSecure

    @Composable
    override fun Prompt(title: String, onResult: (Boolean) -> Unit) {
        val result by rememberUpdatedState(onResult)
        LaunchedEffect(Unit) { result(!DeviceLock.isSecure() || DeviceLock.unlock(title)) }
    }
}

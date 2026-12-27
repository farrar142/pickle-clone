package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect

/** 아이폰의 기기 잠금 확인은 #992 에서 채운다. 그때까지 잠긴 화면은 열지 않는다. */
internal actual val platformDeviceUnlock: DeviceUnlock = object : DeviceUnlock {
    @Composable
    override fun Prompt(title: String, onResult: (Boolean) -> Unit) {
        LaunchedEffect(Unit) { onResult(false) }
    }
}

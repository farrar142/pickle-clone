package app.pickleclone

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import app.pickleclone.debug.PastePanelLayout
import app.pickleclone.debug.PasteTransferDevice
import app.pickleclone.storage.DeviceLock
import app.pickleclone.ui.LocalTransferDevice
import platform.Foundation.NSProcessInfo

/** Debug 구성 전용: 실행 인자 `-PickleTransferPaste` 로 켜면 키 옮기기를 붙여 넣기로 돌린다(명세 13). */
@Composable
internal fun TransferPasteHost(content: @Composable () -> Unit) {
    if ("-PickleTransferPaste" !in NSProcessInfo.processInfo.arguments) return content()
    val device = remember { PasteTransferDevice(DeviceLock::isSecure) }
    CompositionLocalProvider(LocalTransferDevice provides device) { PastePanelLayout(device, content) }
}

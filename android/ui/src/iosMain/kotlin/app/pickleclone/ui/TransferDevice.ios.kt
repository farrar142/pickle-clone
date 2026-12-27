package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import app.pickleclone.ui.peer.QrScanner
import app.pickleclone.vault.IosProximityLink
import app.pickleclone.vault.ProximityException
import app.pickleclone.vault.ProximityLink
import app.pickleclone.vault.iosBluetoothState
import kotlinx.cinterop.ExperimentalForeignApi
import platform.Foundation.NSURL
import platform.LocalAuthentication.LAContext
import platform.LocalAuthentication.LAPolicyDeviceOwnerAuthentication
import platform.UIKit.UIApplication
import platform.UIKit.UIApplicationOpenSettingsURLString
import platform.UIKit.UIDevice

@OptIn(ExperimentalForeignApi::class)
private class IosTransferDevice(override val scanner: QrScanner?) : TransferDevice {
    override val link: ProximityLink = IosProximityLink()
    override val model: String = UIDevice.currentDevice.model

    override suspend fun prepare(role: TransferRole): ProximityException.Reason? = iosBluetoothState()

    override fun hasScreenLock(): Boolean = LAContext().canEvaluatePolicy(LAPolicyDeviceOwnerAuthentication, null)

    override fun openSettings(reason: ProximityException.Reason) {
        val url = NSURL.URLWithString(UIApplicationOpenSettingsURLString) ?: return
        UIApplication.sharedApplication.openURL(url, emptyMap<Any?, Any>(), null)
    }
}

@Composable
internal actual fun platformTransferDevice(): TransferDevice {
    val scanner = LocalPairScanner.current
    return remember(scanner) { IosTransferDevice(scanner) }
}

@Composable
internal actual fun KeepScreenOn() {
    DisposableEffect(Unit) {
        UIApplication.sharedApplication.idleTimerDisabled = true
        onDispose { UIApplication.sharedApplication.idleTimerDisabled = false }
    }
}

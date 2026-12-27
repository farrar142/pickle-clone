package app.pickleclone.ui

import android.Manifest
import android.app.KeyguardManager
import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import app.pickleclone.ui.peer.QrScanner
import app.pickleclone.vault.AndroidProximityLink
import app.pickleclone.vault.ProximityException
import app.pickleclone.vault.ProximityLink
import kotlinx.coroutines.CompletableDeferred

private class AndroidTransferDevice(
    private val context: Context,
    override val scanner: QrScanner?,
    private val request: suspend (Array<String>) -> Unit,
) : TransferDevice {
    override val link: ProximityLink = AndroidProximityLink(context)
    override val model: String = Build.MODEL
    override val scanNeedsLocation = Build.VERSION.SDK_INT < Build.VERSION_CODES.S

    private fun permissions(role: TransferRole): List<String> = when {
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> listOf(
            if (role == TransferRole.HOLDER) Manifest.permission.BLUETOOTH_ADVERTISE else Manifest.permission.BLUETOOTH_SCAN,
            Manifest.permission.BLUETOOTH_CONNECT,
        )
        role == TransferRole.NEW_DEVICE -> listOf(Manifest.permission.ACCESS_FINE_LOCATION)
        else -> emptyList()
    }

    private fun missing(role: TransferRole) = permissions(role).filter { context.checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }

    override fun needsPermission(role: TransferRole) = missing(role).isNotEmpty()

    override suspend fun prepare(role: TransferRole): ProximityException.Reason? {
        val adapter = (context.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager?)?.adapter
        if (adapter == null || !context.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)) return ProximityException.Reason.UNSUPPORTED
        missing(role).takeIf { it.isNotEmpty() }?.let { request(it.toTypedArray()) }
        return when {
            missing(role).isNotEmpty() -> ProximityException.Reason.PERMISSION
            !adapter.isEnabled -> ProximityException.Reason.OFF
            role == TransferRole.NEW_DEVICE && scanNeedsLocation && !locationOn() -> ProximityException.Reason.LOCATION_OFF
            else -> null
        }
    }

    @Suppress("DEPRECATION")
    private fun locationOn(): Boolean = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        context.getSystemService(LocationManager::class.java).isLocationEnabled
    } else {
        Settings.Secure.getInt(context.contentResolver, Settings.Secure.LOCATION_MODE, Settings.Secure.LOCATION_MODE_OFF) != Settings.Secure.LOCATION_MODE_OFF
    }

    override fun hasScreenLock(): Boolean = context.getSystemService(KeyguardManager::class.java).isDeviceSecure

    override fun openSettings(reason: ProximityException.Reason) {
        val intent = when (reason) {
            ProximityException.Reason.LOCATION_OFF -> Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)
            ProximityException.Reason.OFF -> Intent(Settings.ACTION_BLUETOOTH_SETTINGS)
            else -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
        }
        context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
}

/** 권한 창의 답을 기다리는 자리. */
private class PermissionAnswer {
    var waiting: CompletableDeferred<Unit>? = null
}

@Composable
internal actual fun platformTransferDevice(): TransferDevice {
    val context = LocalContext.current
    val scanner = LocalPairScanner.current
    val answer = remember { PermissionAnswer() }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { answer.waiting?.complete(Unit) }
    return remember(context, scanner) {
        AndroidTransferDevice(context.applicationContext, scanner) { permissions ->
            val waiting = CompletableDeferred<Unit>().also { answer.waiting = it }
            launcher.launch(permissions)
            waiting.await()
        }
    }
}

@Composable
internal actual fun KeepScreenOn() {
    val view = LocalView.current
    DisposableEffect(view) {
        view.keepScreenOn = true
        onDispose { view.keepScreenOn = false }
    }
}

package app.pickleclone.ui.call

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import app.pickleclone.ui.activity
import app.pickleclone.ui.askNotificationAfter

/** 마이크를 거절한 뒤 권한 창이 더 뜨지 않는가. 앱 설정에서만 켤 수 있다. */
fun Context.micBlocked(): Boolean = activity()?.shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO) == false

fun Context.openAppSettings() = startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))

/** 마이크 권한을 묻고, 알림 권한을 아직 묻지 않았으면 물은 뒤(답은 따지지 않는다) 통화를 시작한다. 부르는 값은 피클 이름. [LocalCall] 이 없으면 null. */
@Composable
actual fun rememberStartCall(): ((String) -> Unit)? {
    val entry = LocalCall.current ?: return null
    val context = LocalContext.current
    var name by rememberSaveable { mutableStateOf("") }
    // 알림 창의 답을 기다렸다 시작해야 통화 중 알림이 처음부터 뜬다.
    val askNotification = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { entry.calls.start(name) }
    fun start() {
        if (!askNotificationAfter(context, 0) { askNotification.launch(it) }) entry.calls.start(name)
    }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) start() else entry.calls.permissionDenied(name, context.micBlocked())
    }
    return { pickleName ->
        name = pickleName
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            start()
        } else {
            ask.launch(Manifest.permission.RECORD_AUDIO)
        }
    }
}

@Composable
actual fun rememberMicAccess(onResult: (granted: Boolean, blocked: Boolean) -> Unit): MicAccess {
    val context = LocalContext.current
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { onResult(it, !it && context.micBlocked()) }
    return object : MicAccess {
        override fun granted() = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

        override fun request() = ask.launch(Manifest.permission.RECORD_AUDIO)

        override fun openSettings() = context.openAppSettings()
    }
}

package kr.co.sandcorp.pickle.ui.call

import kr.co.sandcorp.pickle.BuildConfig
import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kr.co.sandcorp.pickle.call.CallController
import kr.co.sandcorp.pickle.call.PhoneCallController
import kr.co.sandcorp.pickle.protocol.CallAvailability
import kr.co.sandcorp.pickle.ui.activity
import kr.co.sandcorp.pickle.ui.askNotificationAfter

/** 통화 버튼·화면을 앱에 내보일 만큼 채워졌는가. */
internal const val CALL_READY = !BuildConfig.SELF_SERVER

/** 통화를 여는 자리가 쓰는 것. [availability] 는 서버에 닿지 못하면 null. */
class CallEntry(
    val calls: CallController,
    /** 통화 시간을 세는 시계([CallController] 의 것과 같아야 한다). */
    val now: () -> Long = android.os.SystemClock::elapsedRealtime,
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

/** 마이크를 거절한 뒤 권한 창이 더 뜨지 않는가. 앱 설정에서만 켤 수 있다. */
internal fun Context.micBlocked(): Boolean = activity()?.shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO) == false

internal fun Context.openAppSettings() = startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))

/** 마이크 권한을 묻고, 알림 권한을 아직 묻지 않았으면 물은 뒤(답은 따지지 않는다) 통화를 시작한다. 부르는 값은 피클 이름. [LocalCall] 이 없으면 null. */
@Composable
fun rememberStartCall(): ((String) -> Unit)? {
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

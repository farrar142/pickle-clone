package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember

/**
 * 지금까지 [asked]번 물었고 답이 없으면 알림 권한을 [ask] 로 묻는다(Android 13+). 거절한 사람에게는 묻지 않는다.
 * 첫 말 보내기와 첫 통화가 횟수를 함께 써 되풀이해 묻지 않는다. [asked]가 null 이면 횟수를 보지 않는다. 물었으면 true.
 */
internal fun askNotificationAfter(context: android.content.Context, asked: Int?, ask: (String) -> Unit): Boolean {
    if (android.os.Build.VERSION.SDK_INT < 33) return false
    val prefs = context.getSharedPreferences("notification_ask", android.content.Context.MODE_PRIVATE)
    val count = prefs.getInt("count", 0)
    if (asked != null && count != asked) return false
    val permission = android.Manifest.permission.POST_NOTIFICATIONS
    if (androidx.core.content.ContextCompat.checkSelfPermission(context, permission) == android.content.pm.PackageManager.PERMISSION_GRANTED) return false
    // 참이면 사용자가 거절을 눌렀다.
    val activity = context.activity() ?: return false
    if (activity.shouldShowRequestPermissionRationale(permission)) return false
    prefs.edit().putInt("count", count + 1).apply()
    ask(permission)
    return true
}

/**
 * 이 기기에서 처음 말을 보낼 때 알림 권한을 묻는다(Android 13+). 거절해도 앱은 그대로 쓴다.
 * 서버가 작업을 만들기를 기다리면 바로 홈으로 나간 사용자는 첫 허락 알림을 못 받는다(#190).
 * 답하지 않고 나가 권한 창이 걷혔으면 돌아올 때 한 번 더 묻는다(#406). 거절한 사람에게는 다시 묻지 않는다.
 * 화면이 열리는 것만으로는 묻지 않는다(#128).
 */
@Composable
actual fun askingNotificationOnFirstSend(send: (String) -> Unit): (String) -> Unit {
    val launcher = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) {}
    val context = androidx.compose.ui.platform.LocalContext.current
    fun askAfter(asked: Int) {
        askNotificationAfter(context, asked) { launcher.launch(it) }
    }
    // 권한 창이 닫힐 때의 RESUME 은 빼고, 나갔다 돌아온 것만 본다.
    val returned = androidx.compose.runtime.remember { booleanArrayOf(false) }
    androidx.lifecycle.compose.LifecycleEventEffect(androidx.lifecycle.Lifecycle.Event.ON_START) { returned[0] = true }
    androidx.lifecycle.compose.LifecycleEventEffect(androidx.lifecycle.Lifecycle.Event.ON_RESUME) {
        if (returned[0]) askAfter(1)
        returned[0] = false
    }
    return { text ->
        askAfter(0)
        send(text)
    }
}

/** 실제 전화는 진행 상황을 알림으로 알리므로, 거절하지 않은 사람에게는 「걸기」를 누를 때마다 묻는다. */
@Composable
actual fun askingNotificationOnCall(): () -> Unit {
    val launcher = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) {}
    val context = androidx.compose.ui.platform.LocalContext.current
    return { askNotificationAfter(context, null) { launcher.launch(it) } }
}

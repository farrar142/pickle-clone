package kr.co.sandcorp.pickle.ui.call

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import kr.co.sandcorp.pickle.call.CallController
import kr.co.sandcorp.pickle.protocol.CallAvailability

/** 통화 버튼·화면을 앱에 내보일 만큼 채워졌는가. */
internal const val CALL_READY = false

/** 통화를 여는 자리가 쓰는 것. [availability] 는 서버에 닿지 못하면 null. */
class CallEntry(val calls: CallController, val availability: suspend () -> CallAvailability?)

/** null 이면 통화가 없는 앱이다. */
val LocalCall = compositionLocalOf<CallEntry?> { null }

/** 마이크 권한을 묻고 통화를 시작한다. 부르는 값은 피클 이름. [LocalCall] 이 없으면 null. */
@Composable
fun rememberStartCall(): ((String) -> Unit)? {
    val entry = LocalCall.current ?: return null
    val context = LocalContext.current
    var name by rememberSaveable { mutableStateOf("") }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) entry.calls.start(name) else entry.calls.permissionDenied(name)
    }
    return { pickleName ->
        name = pickleName
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            entry.calls.start(pickleName)
        } else {
            ask.launch(Manifest.permission.RECORD_AUDIO)
        }
    }
}

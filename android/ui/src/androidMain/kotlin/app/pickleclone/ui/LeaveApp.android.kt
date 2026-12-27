package app.pickleclone.ui

import android.app.Activity
import android.content.ContextWrapper
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext

/** 앱을 닫지 않고 작업(task)째 뒤로 보낸다. 활동은 살아 있어 입력 상태가 남는다. */
@Composable
actual fun rememberLeaveApp(): () -> Unit {
    val context = LocalContext.current
    return remember(context) {
        {
            var c = context
            while (c is ContextWrapper && c !is Activity) c = c.baseContext
            (c as? Activity)?.moveTaskToBack(true)
            Unit
        }
    }
}

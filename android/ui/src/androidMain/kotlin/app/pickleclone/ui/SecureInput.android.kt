package app.pickleclone.ui

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.os.Build
import android.view.View
import android.view.Window
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.platform.InterceptPlatformTextInput
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.PlatformTextInputMethodRequest
import java.util.WeakHashMap

/** 창마다 지금 몇 곳이 캡처 금지를 요청하고 있는지. 마지막 하나가 나갈 때 푼다. */
private val secured = WeakHashMap<Window, Int>()

tailrec fun Context.activity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.activity()
    else -> null
}

internal actual val canBlockCapture: Boolean = true

@Composable
actual fun SecureScreen() = Secured(blockAutofill = true)

@Composable
actual fun CaptureBlock() = Secured(blockAutofill = false)

@Composable
internal actual fun SwitcherGuard(on: Boolean) {
    // 앱에서 바로 연 앱 전환 화면은 찍어 둔 그림이 아니라 살아 있는 창을 보인다. 물러난 동안 덮는다.
    var away by remember { mutableStateOf(false) }
    LifecycleResumeEffect(Unit) {
        away = false
        onPauseOrDispose { away = true }
    }
    if (on && away) {
        TopCover { Surface(Modifier.fillMaxSize().testTag("switcher-cover"), color = MaterialTheme.colorScheme.background) {} }
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        // 캡처는 그대로 두고 앱 전환 화면의 그림만 끈다. Activity 마다의 값이라 다시 만들면 다시 넣는다.
        val view = LocalView.current
        DisposableEffect(view, on) {
            view.context.activity()?.setRecentsScreenshotEnabled(!on)
            onDispose {}
        }
    } else if (on) {
        CaptureBlock()
    }
}

@Composable
private fun Secured(blockAutofill: Boolean) {
    val view = LocalView.current
    DisposableEffect(view) {
        val window = view.context.activity()?.window
        val autofill = view.importantForAutofill
        if (blockAutofill) view.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        if (window != null) {
            secured[window] = (secured[window] ?: 0) + 1
            window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        }
        onDispose {
            if (blockAutofill) view.importantForAutofill = autofill
            if (window != null) {
                val left = (secured[window] ?: 1) - 1
                if (left > 0) {
                    secured[window] = left
                } else {
                    secured.remove(window)
                    window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
                }
            }
        }
    }
}

@OptIn(ExperimentalComposeUiApi::class)
@Composable
internal actual fun NoKeyboardLearning(content: @Composable () -> Unit) {
    InterceptPlatformTextInput(
        interceptor = { request, next ->
            next.startInputMethod(
                object : PlatformTextInputMethodRequest {
                    override fun createInputConnection(outAttributes: EditorInfo): InputConnection =
                        request.createInputConnection(outAttributes).also {
                            outAttributes.imeOptions = outAttributes.imeOptions or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
                        }
                },
            )
        },
        content = content,
    )
}

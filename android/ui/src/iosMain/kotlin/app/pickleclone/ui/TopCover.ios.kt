package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.window.ComposeUIViewController
import app.pickleclone.designsystem.FollowSystemTextSize
import platform.UIKit.UIWindow
import platform.UIKit.UIWindowLevelAlert
import platform.UIKit.UIWindowScene
import platform.UIKit.overrideUserInterfaceStyle

/** 시스템이 띄운 시트까지 덮으려고 창을 하나 더 둔다. */
@Composable
internal actual fun TopCover(content: @Composable () -> Unit) {
    val current by rememberUpdatedState(content)
    val display by rememberUpdatedState(LocalDisplay.current)
    DisposableEffect(Unit) {
        val previous = appWindows().firstOrNull { it.isKeyWindow() } ?: appWindows().firstOrNull()
        val scene: UIWindowScene? = previous?.windowScene
        val window = scene?.let { UIWindow(windowScene = it) }
        if (window != null) {
            window.windowLevel = UIWindowLevelAlert + 1.0
            previous?.let { window.overrideUserInterfaceStyle = it.overrideUserInterfaceStyle }
            window.rootViewController = ComposeUIViewController {
                val shown = display
                FollowSystemTextSize { if (shown != null) DisplayTheme(shown) { current() } else current() }
            }
            window.makeKeyAndVisible()
        }
        onDispose {
            window?.hidden = true
            previous?.makeKeyWindow()
        }
    }
}

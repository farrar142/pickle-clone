package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import kotlinx.cinterop.ExperimentalForeignApi
import platform.Foundation.NSNotificationCenter
import platform.UIKit.UIApplication
import platform.UIKit.UIApplicationState
import platform.UIKit.UIApplicationDidBecomeActiveNotification
import platform.UIKit.UIApplicationWillResignActiveNotification
import platform.UIKit.UIColor
import platform.UIKit.UIView
import platform.UIKit.UIViewAutoresizingFlexibleHeight
import platform.UIKit.UIViewAutoresizingFlexibleWidth
import platform.UIKit.systemBackgroundColor
import platform.darwin.NSObjectProtocol

internal actual val canBlockCapture: Boolean = false

/** 아이폰은 캡처를 막을 수 없어, 앱 전환 화면에 찍히는 그림만 가린다(명세 13). */
@Composable
actual fun CaptureBlock() {
    DisposableEffect(Unit) {
        SwitcherCover.acquire()
        onDispose { SwitcherCover.release() }
    }
}

@Composable
internal actual fun SwitcherGuard(on: Boolean) {
    if (on) CaptureBlock()
}

/** 가려야 하는 화면이 하나라도 있는 동안, 앱이 비활성일 때 모든 창을 덮는다. 메인 스레드에서만 부른다. */
private object SwitcherCover {
    private var holders = 0
    private var observers = emptyList<NSObjectProtocol>()
    private var covers = emptyList<UIView>()

    fun acquire() {
        if (holders++ > 0) return
        val center = NSNotificationCenter.defaultCenter
        observers = listOf(
            center.addObserverForName(UIApplicationWillResignActiveNotification, null, null) { cover() },
            center.addObserverForName(UIApplicationDidBecomeActiveNotification, null, null) { uncover() },
        )
        // 이미 비활성일 때 뜬 화면은 알림이 오지 않는다.
        if (UIApplication.sharedApplication.applicationState != UIApplicationState.UIApplicationStateActive) cover()
    }

    fun release() {
        if (--holders > 0) return
        observers.forEach { NSNotificationCenter.defaultCenter.removeObserver(it) }
        observers = emptyList()
        uncover()
    }

    @OptIn(ExperimentalForeignApi::class)
    private fun cover() {
        uncover()
        covers = appWindows().map { window ->
            UIView(frame = window.bounds).also {
                it.backgroundColor = UIColor.systemBackgroundColor
                it.autoresizingMask = UIViewAutoresizingFlexibleWidth or UIViewAutoresizingFlexibleHeight
                window.addSubview(it)
            }
        }
    }

    private fun uncover() {
        covers.forEach { it.removeFromSuperview() }
        covers = emptyList()
    }
}

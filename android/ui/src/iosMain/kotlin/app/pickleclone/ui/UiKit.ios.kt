package app.pickleclone.ui

import platform.UIKit.UIActivityViewController
import platform.UIKit.UIAlertController
import platform.UIKit.UIAlertControllerStyleAlert
import platform.UIKit.UIApplication
import platform.UIKit.UIViewController
import platform.UIKit.UIWindow
import platform.UIKit.UIWindowScene
import platform.UIKit.popoverPresentationController
import platform.darwin.DISPATCH_TIME_NOW
import platform.darwin.NSEC_PER_MSEC
import platform.darwin.dispatch_after
import platform.darwin.dispatch_get_main_queue
import platform.darwin.dispatch_time

internal fun appWindows(): List<UIWindow> = UIApplication.sharedApplication.connectedScenes
    .filterIsInstance<UIWindowScene>()
    .flatMap { it.windows.filterIsInstance<UIWindow>() }

/** 지금 맨 위에 떠 있는 화면. 시스템 창은 여기에서 띄운다. */
internal fun topViewController(): UIViewController? {
    val windows = appWindows()
    var top = (windows.firstOrNull { it.isKeyWindow() } ?: windows.firstOrNull())?.rootViewController ?: return null
    while (true) top = top.presentedViewController?.takeUnless { it.isBeingDismissed() } ?: return top
}

/** 공유 창. 아이패드에서는 화면에 붙여 띄운다. */
internal fun presentShare(item: Any) = presentShareAll(listOf(item))

internal fun presentShareAll(items: List<Any>) {
    val host = topViewController() ?: return
    val sheet = UIActivityViewController(activityItems = items, applicationActivities = null)
    sheet.popoverPresentationController?.sourceView = host.view
    host.presentViewController(sheet, animated = true, completion = null)
}

/** 잠깐 떴다 사라지는 안내(안드로이드의 Toast 자리). */
internal fun showNotice(message: String) {
    val host = topViewController() ?: return
    val notice = UIAlertController.alertControllerWithTitle(null, message, UIAlertControllerStyleAlert)
    host.presentViewController(notice, animated = true, completion = null)
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 1_500L * NSEC_PER_MSEC.toLong()), dispatch_get_main_queue()) {
        notice.dismissViewControllerAnimated(true, completion = null)
    }
}

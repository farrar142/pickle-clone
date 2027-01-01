package app.pickleclone.ui

import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.camera_close
import app.pickleclone.ui.resources.camera_off_body
import app.pickleclone.ui.resources.camera_off_title
import app.pickleclone.ui.resources.camera_open_settings
import org.jetbrains.compose.resources.getString
import platform.Foundation.NSURL
import platform.UIKit.UIActivityViewController
import platform.UIKit.UIAlertAction
import platform.UIKit.UIAlertActionStyleCancel
import platform.UIKit.UIAlertActionStyleDefault
import platform.UIKit.UIAlertController
import platform.UIKit.UIAlertControllerStyleAlert
import platform.UIKit.UIApplication
import platform.UIKit.UIApplicationOpenSettingsURLString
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

/** 카메라를 거절한 뒤에는 설정에서만 켤 수 있다. */
internal suspend fun presentCameraOff() {
    val title = getString(Res.string.camera_off_title)
    val message = getString(Res.string.camera_off_body)
    val settings = getString(Res.string.camera_open_settings)
    val close = getString(Res.string.camera_close)
    val host = topViewController() ?: return
    val alert = UIAlertController.alertControllerWithTitle(title, message, UIAlertControllerStyleAlert)
    alert.addAction(UIAlertAction.actionWithTitle(close, UIAlertActionStyleCancel, null))
    alert.addAction(
        UIAlertAction.actionWithTitle(settings, UIAlertActionStyleDefault) { _ ->
            NSURL.URLWithString(UIApplicationOpenSettingsURLString)?.let { UIApplication.sharedApplication.openURL(it, emptyMap<Any?, Any>(), null) }
        },
    )
    host.presentViewController(alert, animated = true, completion = null)
}

package app.pickleclone.ui.peer

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asSkiaBitmap
import app.pickleclone.ui.presentShare
import app.pickleclone.ui.presentShareAll
import kotlinx.cinterop.BetaInteropApi
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import org.jetbrains.skia.EncodedImageFormat
import org.jetbrains.skia.Image
import platform.Foundation.NSCharacterSet
import platform.Foundation.NSData
import platform.Foundation.NSString
import platform.Foundation.NSURL
import platform.Foundation.URLQueryAllowedCharacterSet
import platform.Foundation.create
import platform.Foundation.stringByAddingPercentEncodingWithAllowedCharacters
import platform.UIKit.UIApplication
import platform.UIKit.UIApplicationOpenURLOptionUniversalLinksOnly
import platform.UIKit.UIImage
import platform.UIKit.UIPasteboard

private const val UNRESERVED = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"

@OptIn(ExperimentalForeignApi::class, BetaInteropApi::class)
private val out = object : ShareOut {
    override fun copy(text: String) {
        UIPasteboard.generalPasteboard.string = text
    }

    override fun share(link: String) = presentShare(link)

    override fun invite(card: ImageBitmap?, message: String) {
        val image = card?.let { bitmap ->
            Image.makeFromBitmap(bitmap.asSkiaBitmap()).encodeToData(EncodedImageFormat.PNG)?.bytes?.let { bytes ->
                bytes.usePinned { UIImage(data = NSData.create(bytes = it.addressOf(0), length = bytes.size.toULong())) }
            }
        }
        presentShareAll(listOfNotNull(image, message))
    }

    override val apps = InviteApp.entries

    override fun send(app: InviteApp, card: ImageBitmap?, message: String) {
        // 카카오톡은 SDK 없이 글을 담아 바로 여는 공식 방법이 없어 공유 창이다. 그림도 함께 간다.
        if (app == InviteApp.KakaoTalk) return invite(card, message)
        // LINE 과 Threads 의 주소는 글만 받는다.
        val text = (message as NSString).stringByAddingPercentEncodingWithAllowedCharacters(NSCharacterSet.characterSetWithCharactersInString(UNRESERVED)) ?: return share(message)
        val threads = app == InviteApp.Threads
        val address = if (threads) "https://www.threads.com/intent/post?text=$text" else "https://line.me/R/share?text=$text"
        val url = NSURL.URLWithString(address) ?: return share(message)
        // LINE 은 앱이 없으면 웹을 열지 않고 공유 창으로 간다. Threads 의 작성 주소는 웹에서도 글을 쓴다.
        val options = if (threads) emptyMap<Any?, Any>() else mapOf<Any?, Any>(UIApplicationOpenURLOptionUniversalLinksOnly to true)
        UIApplication.sharedApplication.openURL(url, options) { opened -> if (!opened) share(message) }
    }

    override fun sms(message: String) {
        val body = (message as NSString).stringByAddingPercentEncodingWithAllowedCharacters(NSCharacterSet.URLQueryAllowedCharacterSet) ?: return
        val url = NSURL.URLWithString("sms:&body=$body") ?: return
        UIApplication.sharedApplication.openURL(url, emptyMap<Any?, Any>(), null)
    }
}

@Composable
internal actual fun rememberShareOut(): ShareOut = out

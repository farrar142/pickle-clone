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
import platform.UIKit.UIImage
import platform.UIKit.UIPasteboard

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

    override fun sms(message: String) {
        val body = (message as NSString).stringByAddingPercentEncodingWithAllowedCharacters(NSCharacterSet.URLQueryAllowedCharacterSet) ?: return
        val url = NSURL.URLWithString("sms:&body=$body") ?: return
        UIApplication.sharedApplication.openURL(url, emptyMap<Any?, Any>(), null)
    }
}

@Composable
internal actual fun rememberShareOut(): ShareOut = out

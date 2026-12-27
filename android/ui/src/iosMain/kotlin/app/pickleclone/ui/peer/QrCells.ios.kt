package app.pickleclone.ui.peer

import kotlinx.cinterop.BetaInteropApi
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.useContents
import kotlinx.cinterop.usePinned
import platform.CoreImage.CIContext
import platform.CoreImage.CIFilter
import platform.CoreImage.createCGImage
import platform.CoreImage.filterWithName
import platform.CoreGraphics.CGBitmapContextCreate
import platform.CoreGraphics.CGColorSpaceCreateDeviceGray
import platform.CoreGraphics.CGColorSpaceRelease
import platform.CoreGraphics.CGContextDrawImage
import platform.CoreGraphics.CGContextRelease
import platform.CoreGraphics.CGImageAlphaInfo
import platform.CoreGraphics.CGImageGetHeight
import platform.CoreGraphics.CGImageGetWidth
import platform.CoreGraphics.CGImageRelease
import platform.CoreGraphics.CGRectMake
import platform.Foundation.NSData
import platform.Foundation.NSString
import platform.Foundation.NSUTF8StringEncoding
import platform.Foundation.create
import platform.Foundation.dataUsingEncoding
import platform.Foundation.setValue

/** 안드로이드(zxing)와 같은 여백. */
private const val QUIET_ZONE = 4

/** CoreImage 가 그린 QR(한 칸 = 한 점)을 읽어 칸으로 옮긴다. */
@OptIn(ExperimentalForeignApi::class, BetaInteropApi::class)
internal actual fun qrCells(value: String): List<BooleanArray>? {
    val filter = CIFilter.filterWithName("CIQRCodeGenerator") ?: return null
    filter.setValue(NSString.create(string = value).dataUsingEncoding(NSUTF8StringEncoding), forKey = "inputMessage")
    filter.setValue("L", forKey = "inputCorrectionLevel")
    val output = filter.outputImage ?: return null
    val image = CIContext().createCGImage(output, output.extent) ?: return null
    try {
        val width = CGImageGetWidth(image).toInt()
        val height = CGImageGetHeight(image).toInt()
        val gray = ByteArray(width * height)
        val space = CGColorSpaceCreateDeviceGray()
        val drawn = gray.usePinned { pinned ->
            val context = CGBitmapContextCreate(pinned.addressOf(0), width.toULong(), height.toULong(), 8u, width.toULong(), space, CGImageAlphaInfo.kCGImageAlphaNone.value)
            context?.let {
                CGContextDrawImage(it, CGRectMake(0.0, 0.0, width.toDouble(), height.toDouble()), image)
                CGContextRelease(it)
            } != null
        }
        CGColorSpaceRelease(space)
        if (!drawn) return null
        fun dark(x: Int, y: Int) = gray[y * width + x].toUByte() < 128u
        // 위치 표시가 세 모서리에 닿아 있어, 어두운 점의 테두리가 QR 의 크기다.
        val xs = (0 until width).filter { x -> (0 until height).any { dark(x, it) } }
        val ys = (0 until height).filter { y -> (0 until width).any { dark(it, y) } }
        if (xs.isEmpty()) return null
        val side = xs.last() - xs.first() + 1 + QUIET_ZONE * 2
        return List(side) { x ->
            BooleanArray(side) { y ->
                val px = x - QUIET_ZONE + xs.first()
                val py = y - QUIET_ZONE + ys.first()
                px in xs.first()..xs.last() && py in ys.first()..ys.last() && dark(px, py)
            }
        }
    } finally {
        CGImageRelease(image)
    }
}

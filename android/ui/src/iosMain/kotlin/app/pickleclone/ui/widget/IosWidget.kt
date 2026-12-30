@file:OptIn(ExperimentalForeignApi::class, BetaInteropApi::class, kotlinx.cinterop.UnsafeNumber::class)

package app.pickleclone.ui.widget

import app.pickleclone.protocol.PickleLook
import kotlinx.cinterop.BetaInteropApi
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.convert
import kotlinx.cinterop.usePinned
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import platform.Foundation.NSData
import platform.Foundation.NSFileManager
import platform.Foundation.create
import platform.Foundation.writeToFile

/** Swift 가 구현한다. */
fun interface WidgetReloader {
    fun reload()
}

/**
 * App Group 폴더에 두는 사본. 확장(`iosApp/PickleWidget`)이 `widget.json` 과 `look.png` 를 읽는다.
 * [directory] 가 null 이면(App Group 을 열지 못한 빌드) 아무것도 쓰지 않는다. [reload] 는 위젯을 다시 그리게 한다(Swift 의 WidgetKit).
 */
class IosWidgetSnapshot(private val directory: String?, private val reload: WidgetReloader) : WidgetSnapshot {
    override fun write(name: String, look: PickleLook?, png: ByteArray?) {
        val folder = directory ?: return
        NSFileManager.defaultManager.createDirectoryAtPath(folder, withIntermediateDirectories = true, attributes = null, error = null)
        val image = "$folder/$IMAGE"
        if (png == null) remove(image) else png.toData().writeToFile(image, atomically = true)
        // 옅은 배경은 단색 모습만 쓴다.
        val fields = buildMap {
            put("name", JsonPrimitive(name))
            look?.takeIf { it.kind == "plain" }?.let { put("plain", JsonPrimitive(it.color)) }
        }
        JsonObject(fields).toString().encodeToByteArray().toData().writeToFile("$folder/$VALUES", atomically = true)
        reload.reload()
    }

    override fun clear() {
        val folder = directory ?: return
        remove("$folder/$VALUES")
        remove("$folder/$IMAGE")
        reload.reload()
    }

    private fun remove(path: String) {
        NSFileManager.defaultManager.removeItemAtPath(path, error = null)
    }

    private fun ByteArray.toData(): NSData =
        if (isEmpty()) NSData() else usePinned { NSData.create(bytes = it.addressOf(0), length = size.convert()) }

    private companion object {
        const val VALUES = "widget.json"
        const val IMAGE = "look.png"
    }
}

/** 아이폰에는 앱에서 위젯을 추가하는 API 가 없어 늘 손으로 추가하는 법을 보인다. */
object IosWidgetPin : WidgetPin {
    override val supported = false

    override fun request() = Unit
}

@file:OptIn(ExperimentalForeignApi::class, BetaInteropApi::class, kotlinx.cinterop.UnsafeNumber::class)

package app.pickleclone.ui.widget

import app.pickleclone.protocol.PickleLook
import app.pickleclone.storage.KeychainItem
import kotlinx.cinterop.BetaInteropApi
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.convert
import kotlinx.cinterop.usePinned
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import platform.posix.memcpy
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi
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

/** 확장(`iosApp/PickleWidget`)에 사본을 넘기는 길. 쓰고 비우지 못해도 던지지 않는다. */
interface WidgetStore {
    fun save(values: Map<String, String>, png: ByteArray?)

    fun clear()

    /** 소리 상태는 사본과 따로 둔다. 로그아웃해도 남는다. */
    fun saveSounds(values: Map<String, String>)

    fun loadSounds(): Map<String, String>
}

/** App Group 폴더의 `widget.json` 과 `look.png`. */
class FolderWidgetStore(private val directory: String) : WidgetStore {
    override fun save(values: Map<String, String>, png: ByteArray?) {
        NSFileManager.defaultManager.createDirectoryAtPath(directory, withIntermediateDirectories = true, attributes = null, error = null)
        val image = "$directory/$IMAGE"
        if (png == null) remove(image) else png.toData().writeToFile(image, atomically = true)
        encode(values).toData().writeToFile("$directory/$VALUES", atomically = true)
    }

    override fun clear() {
        remove("$directory/$VALUES")
        remove("$directory/$IMAGE")
    }

    override fun saveSounds(values: Map<String, String>) {
        NSFileManager.defaultManager.createDirectoryAtPath(directory, withIntermediateDirectories = true, attributes = null, error = null)
        encode(values).toData().writeToFile("$directory/$SOUNDS", atomically = true)
    }

    override fun loadSounds(): Map<String, String> =
        NSData.create(contentsOfFile = "$directory/$SOUNDS")?.let { decode(it.toBytes()) }.orEmpty()

    private fun remove(path: String) {
        NSFileManager.defaultManager.removeItemAtPath(path, error = null)
    }

    private fun ByteArray.toData(): NSData =
        if (isEmpty()) NSData() else usePinned { NSData.create(bytes = it.addressOf(0), length = size.convert()) }

    private fun NSData.toBytes(): ByteArray =
        ByteArray(length.toInt()).also { out -> if (out.isNotEmpty()) out.usePinned { memcpy(it.addressOf(0), bytes, length) } }

    private companion object {
        const val VALUES = "widget.json"
        const val IMAGE = "look.png"
        const val SOUNDS = "sounds.json"
    }
}

/**
 * 키체인 공유 그룹의 항목 하나. 그림은 `look` 에 base64 로 담는다.
 * 키체인은 앱을 지워도 남으므로 [install](앱 번들이 든 폴더 이름)을 함께 적고, 확장은 자기 것과 다르면 쓰지 않는다.
 */
class KeychainWidgetStore(private val item: KeychainItem, private val sounds: KeychainItem, private val install: String) : WidgetStore {
    override fun saveSounds(values: Map<String, String>) {
        runCatching { sounds.write(encode(values + ("install" to install))) }
    }

    override fun loadSounds(): Map<String, String> =
        runCatching { sounds.read()?.let(::decode) }.getOrNull()?.takeIf { it["install"] == install }.orEmpty()

    @OptIn(ExperimentalEncodingApi::class)
    override fun save(values: Map<String, String>, png: ByteArray?) {
        val look = png?.let { mapOf("look" to Base64.encode(it)) }.orEmpty()
        runCatching { item.write(encode(values + look + ("install" to install))) }
    }

    override fun clear() {
        runCatching { item.delete() }
    }
}

private fun encode(values: Map<String, String>): ByteArray =
    JsonObject(values.mapValues { JsonPrimitive(it.value) }).toString().encodeToByteArray()

private fun decode(bytes: ByteArray): Map<String, String> =
    runCatching { Json.parseToJsonElement(bytes.decodeToString()).jsonObject.mapValues { it.value.jsonPrimitive.content } }.getOrDefault(emptyMap())

/** [store] 가 null 이면(App Group 을 열지 못한 빌드) 아무것도 쓰지 않는다. [reload] 는 위젯을 다시 그리게 한다(Swift 의 WidgetKit). */
class IosWidgetSnapshot(private val store: WidgetStore?, private val reload: WidgetReloader) : WidgetSnapshot {
    override fun write(name: String, look: PickleLook?, png: ByteArray?) {
        val store = store ?: return
        // 옅은 배경은 단색 모습만 쓴다.
        val values = buildMap {
            put("name", name)
            look?.takeIf { it.kind == "plain" }?.let { put("plain", it.color) }
        }
        store.save(values, png)
        reload.reload()
    }

    override fun clear() {
        val store = store ?: return
        store.clear()
        reload.reload()
    }
}

/** 아이폰에는 앱에서 위젯을 추가하는 API 가 없어 늘 손으로 추가하는 법을 보인다. */
object IosWidgetPin : WidgetPin {
    override val supported = false

    override fun request() = Unit
}

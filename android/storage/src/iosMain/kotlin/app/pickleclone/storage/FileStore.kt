package app.pickleclone.storage

import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import platform.Foundation.NSData
import platform.Foundation.NSFileManager
import platform.Foundation.NSLock
import platform.Foundation.dataWithContentsOfFile
import platform.Foundation.writeToFile

/**
 * 이름-값을 파일 하나에 둔다(안드로이드의 SharedPreferences 자리). 값은 넣는 쪽이 [SecretBox] 로 봉인한다.
 * 깨진 파일은 빈 것으로 보고, 있는데 읽지 못하면 던진다.
 */
class FileStore private constructor(private val path: String) {
    private val lock = NSLock()
    private val format = MapSerializer(String.serializer(), String.serializer())

    fun get(key: String): String? = locked { read()[key] }

    /** 여러 이름을 같은 때의 내용에서 읽는다. */
    fun getAll(keys: List<String>): List<String?> = locked { read().let { values -> keys.map(values::get) } }

    fun isEmpty(): Boolean = locked { read().isEmpty() }

    /** 값이 `null` 인 이름은 지운다. 한 번에 쓴다. */
    fun edit(changes: Map<String, String?>) = locked {
        val values = read().toMutableMap()
        changes.forEach { (key, value) -> if (value == null) values.remove(key) else values[key] = value }
        write(values)
    }

    fun clear() = locked { write(emptyMap()) }

    /** 파일째 지운다. 쓸 수 없는 캐시에 옛 값이 남지 않게 한다. */
    fun drop() {
        locked { NSFileManager.defaultManager.removeItemAtPath(path, null) }
    }

    private fun read(): Map<String, String> {
        if (!NSFileManager.defaultManager.fileExistsAtPath(path)) return emptyMap()
        val bytes = checkNotNull(NSData.dataWithContentsOfFile(path)) { "저장 파일을 읽지 못했다" }.toByteArray()
        return try {
            Json.decodeFromString(format, bytes.decodeToString())
        } catch (_: IllegalArgumentException) {
            emptyMap()
        }
    }

    private fun write(values: Map<String, String>) =
        check(Json.encodeToString(format, values).encodeToByteArray().toData().writeToFile(path, atomically = true)) { "저장 파일을 쓰지 못했다" }

    private fun <R> locked(block: () -> R): R = lock.locked(block)

    companion object {
        private val registry = mutableMapOf<String, FileStore>()
        private val registryLock = NSLock()

        internal fun at(path: String): FileStore = registryLock.locked { registry.getOrPut(path) { FileStore(path) } }
    }
}

internal fun <R> NSLock.locked(block: () -> R): R {
    lock()
    try {
        return block()
    } finally {
        unlock()
    }
}

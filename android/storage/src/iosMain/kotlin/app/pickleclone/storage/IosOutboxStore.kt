package app.pickleclone.storage

import app.pickleclone.protocol.OutboxEntry
import app.pickleclone.protocol.OutboxStore
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/** 못 보낸 말을 [SecretBox] 로 봉인해 파일에 둔다. 열 수 없는 값(키가 없어졌거나 깨짐)은 버린다. */
class IosOutboxStore(
    private val file: FileStore,
    private val box: SecretBox,
) : OutboxStore {
    constructor(storage: AppStorage) : this(storage.file("pickle_outbox"), storage.box)

    override fun load(): List<OutboxEntry> {
        val sealed = file.get(KEY) ?: return emptyList()
        val plain = box.open(sealed) ?: return clearAndEmpty()
        return try {
            Json.parseToJsonElement(plain).jsonArray.map { element ->
                val entry = element.jsonObject
                OutboxEntry(
                    entry.getValue("clientId").jsonPrimitive.content,
                    entry.getValue("text").jsonPrimitive.content,
                    entry["requestId"]?.takeIf { it != JsonNull }?.jsonPrimitive?.content,
                )
            }
        } catch (_: IllegalArgumentException) {
            clearAndEmpty()
        } catch (_: NoSuchElementException) {
            clearAndEmpty()
        }
    }

    override fun save(entries: List<OutboxEntry>) {
        if (entries.isEmpty()) {
            file.edit(mapOf(KEY to null))
            return
        }
        val json = buildJsonArray {
            entries.forEach { entry ->
                addJsonObject {
                    put("clientId", entry.clientId)
                    put("text", entry.text)
                    entry.requestId?.let { put("requestId", it) }
                }
            }
        }
        file.edit(mapOf(KEY to box.seal(json.toString())))
    }

    private fun clearAndEmpty(): List<OutboxEntry> {
        file.edit(mapOf(KEY to null))
        return emptyList()
    }

    private companion object {
        const val KEY = "entries"
    }
}

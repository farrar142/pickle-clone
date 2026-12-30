package app.pickleclone.storage

import app.pickleclone.protocol.PcRecord
import app.pickleclone.protocol.PcStore
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put

/** 「PC id → 이름·PC 공개 열쇠·서명해 둔 상한」. 비밀값은 없다. */
class IosPcStore(private val file: FileStore) : PcStore {
    constructor(storage: AppStorage) : this(storage.file("pickle_pcs"))

    override fun get(id: String): PcRecord? = file.get(id)?.let { text ->
        runCatching {
            val o = Json.parseToJsonElement(text).jsonObject
            fun text(name: String) = o.getValue(name).jsonPrimitive.content
            PcRecord(
                id, text("name"), text("pcPublicKey"), text("phonePublicKey"), text("userId"), text("level"),
                o.getValue("serial").jsonPrimitive.long, o.getValue("issuedAt").jsonPrimitive.long, o["declined"]?.jsonPrimitive?.content,
            )
        }.getOrNull()
    }

    override fun put(record: PcRecord) {
        val json = buildJsonObject {
            put("name", record.name)
            put("pcPublicKey", record.pcPublicKey)
            put("phonePublicKey", record.phonePublicKey)
            put("userId", record.userId)
            put("level", record.level)
            put("serial", record.serial)
            put("issuedAt", record.issuedAt)
            record.declined?.let { put("declined", it) }
        }
        file.edit(mapOf(record.id to json.toString()))
    }

    override fun remove(id: String) = file.edit(mapOf(id to null))

    override fun clear() = file.clear()

    override fun isEmpty(): Boolean = file.isEmpty()
}

package kr.co.sandcorp.pickle.vault

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** 업스트림 고정 커밋의 `protocol/vectors.json` 과 서버와 함께 보는 `bind.json`. */
object Vectors {
    val upstream: JsonObject by lazy { read(File(System.getProperty("vault.vectors")!!)) }
    val bind: JsonObject by lazy { read(File(System.getProperty("vault.fixtures")!!, "bind.json")) }

    private fun read(file: File) = Json.parseToJsonElement(file.readText()).jsonObject
}

fun JsonElement.at(vararg path: String): JsonElement = path.fold(this) { node, key -> node.jsonObject.getValue(key) }
fun JsonElement.list(vararg path: String): List<JsonObject> = at(*path).jsonArray.map { it.jsonObject }
fun JsonElement.str(vararg path: String): String = at(*path).jsonPrimitive.content
fun JsonElement.strings(vararg path: String): List<String> = (at(*path) as JsonArray).map { it.jsonPrimitive.content }
fun bytes(text: String): ByteArray = B64u.decode(text)!!

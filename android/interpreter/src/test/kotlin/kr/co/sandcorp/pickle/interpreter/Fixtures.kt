package kr.co.sandcorp.pickle.interpreter

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File

/** `schema/fixtures/` 읽기. 경로는 Gradle 이 `pickle.fixtures` 로 넘긴다. */
object Fixtures {
    private val dir = File(System.getProperty("pickle.fixtures") ?: error("pickle.fixtures 가 없다"))

    fun file(path: String): File = File(dir, path).also { check(it.isFile) { "fixture 없음: $it" } }

    fun json(path: String): JsonObject = Json.parseToJsonElement(file(path).readText()).jsonObject

    fun text(path: String): String = file(path).readText()
}

fun JsonObject.cases(key: String = "cases"): List<JsonObject> = getValue(key).jsonArray.map { it.jsonObject }

fun JsonObject.name(): String = getValue("name").jsonPrimitive.content

fun JsonElement?.scope(): Scope = (this as? JsonObject)?.entries?.associate { (k, v) -> k to v.toValue() } ?: emptyMap()

/** 식 시험 `expect`: `{"error": 종류}` 면 그 종류. */
fun JsonElement.errorKind(): String? = (this as? JsonObject)?.get("error")?.jsonPrimitive?.content

fun JsonArray.names(): List<String> = map { it.jsonObject.name() }

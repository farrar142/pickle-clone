package kr.co.sandcorp.pickle.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * RFC 6902 JSON Patch 의 카드가 쓰는 부분(`add`·`replace`·`remove`·`test`). 경로는 RFC 6901(`~0`·`~1`, 배열 끝 `-`).
 * 맞지 않는 연산(없는 경로·배열 범위 밖·모르는 `op`)은 그 연산만 건너뛴다 — 앱은 죽지 않는다.
 */
object JsonPatch {
    fun apply(doc: JsonElement, ops: JsonArray): JsonElement {
        var cur = doc
        for (op in ops) {
            val o = (op as? JsonObject) ?: continue
            cur = runCatching { applyOne(cur, o) }.getOrDefault(cur)
        }
        return cur
    }

    private fun applyOne(doc: JsonElement, op: JsonObject): JsonElement {
        val path = parsePath(op["path"]?.jsonPrimitive?.contentOrNull ?: return doc)
        val value = op["value"]
        return when (op["op"]?.jsonPrimitive?.contentOrNull) {
            "add" -> edit(doc, path) { parent, key -> add(parent, key, value ?: return@edit parent) }
            "replace" -> edit(doc, path) { parent, key -> replace(parent, key, value ?: return@edit parent) }
            "remove" -> edit(doc, path) { parent, key -> remove(parent, key) }
            else -> doc
        }
    }

    private fun parsePath(p: String): List<String> =
        if (p.isEmpty()) emptyList() else p.removePrefix("/").split("/").map { it.replace("~1", "/").replace("~0", "~") }

    /** 부모까지 내려가 `f` 로 마지막 키를 바꾸고, 바뀐 부모를 위로 이어 붙인다(원본은 건드리지 않는다). */
    private fun edit(node: JsonElement, path: List<String>, f: (JsonElement, String) -> JsonElement): JsonElement {
        if (path.isEmpty()) return node
        if (path.size == 1) return f(node, path[0])
        val head = path[0]
        return when (node) {
            is JsonObject -> JsonObject(node + (head to edit(node[head] ?: return node, path.drop(1), f)))
            is JsonArray -> {
                val i = head.toIntOrNull() ?: return node
                if (i !in node.indices) return node
                JsonArray(node.toMutableList().also { it[i] = edit(node[i], path.drop(1), f) })
            }
            else -> node
        }
    }

    private fun add(parent: JsonElement, key: String, v: JsonElement): JsonElement = when (parent) {
        is JsonObject -> JsonObject(parent + (key to v))
        is JsonArray -> {
            val i = if (key == "-") parent.size else key.toIntOrNull() ?: return parent
            if (i !in 0..parent.size) parent else JsonArray(parent.toMutableList().also { it.add(i, v) })
        }
        else -> parent
    }

    private fun replace(parent: JsonElement, key: String, v: JsonElement): JsonElement = when (parent) {
        is JsonObject -> if (key in parent) JsonObject(parent + (key to v)) else parent
        is JsonArray -> {
            val i = key.toIntOrNull() ?: return parent
            if (i !in parent.indices) parent else JsonArray(parent.toMutableList().also { it[i] = v })
        }
        else -> parent
    }

    private fun remove(parent: JsonElement, key: String): JsonElement = when (parent) {
        is JsonObject -> JsonObject(parent - key)
        is JsonArray -> {
            val i = key.toIntOrNull() ?: return parent
            if (i !in parent.indices) parent else JsonArray(parent.toMutableList().also { it.removeAt(i) })
        }
        else -> parent
    }
}

/** 시험·진단용: 문자열 값 하나. */
internal fun JsonElement.str(): String? = (this as? JsonPrimitive)?.contentOrNull
internal fun JsonElement.obj(): JsonObject? = runCatching { jsonObject }.getOrNull()

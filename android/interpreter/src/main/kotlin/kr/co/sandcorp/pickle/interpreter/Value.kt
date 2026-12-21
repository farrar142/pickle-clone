package kr.co.sandcorp.pickle.interpreter

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.math.abs
import kotlin.math.floor

/** 식이 다루는 값. JSON 값과 같은 모양이다. */
sealed interface Value {
    data object Null : Value
    data class Bool(val v: Boolean) : Value
    data class Num(val v: Double) : Value
    data class Str(val v: String) : Value
    data class Arr(val items: List<Value>) : Value
    data class Obj(val fields: Map<String, Value>) : Value
}

fun JsonElement.toValue(): Value = when (this) {
    is JsonNull -> Value.Null
    is JsonPrimitive -> when {
        isString -> Value.Str(content)
        content == "true" -> Value.Bool(true)
        content == "false" -> Value.Bool(false)
        else -> content.toDoubleOrNull()?.let { Value.Num(it) } ?: Value.Null
    }
    is JsonArray -> Value.Arr(map { it.toValue() })
    is JsonObject -> Value.Obj(entries.associate { (k, v) -> k to v.toValue() })
}

/** 숫자를 글자로: 정수면 소수점 없이(`3`), 아니면 `0.75`. */
internal fun numToString(d: Double): String =
    if (d.isFinite() && d == floor(d) && abs(d) < 1e15) d.toLong().toString() else d.toString()

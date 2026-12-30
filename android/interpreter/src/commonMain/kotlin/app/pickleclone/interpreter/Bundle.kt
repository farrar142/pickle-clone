package app.pickleclone.interpreter

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull

/** 노드의 구조 키. 나머지는 속성이라 `{{ }}` 를 풀어 낸다. */
internal val STRUCTURAL_KEYS = setOf("type", "visible", "forEach", "as", "fallback", "children")

/** 그릴 줄 아는 type. */
val KNOWN_TYPES = setOf("Column", "Row", "Card", "Text", "Icon", "Spacer", "Divider", "Progress", "FileCard", "Button", "SecretForm", "Takeover", "PeerActions", "PendingActions", "PhoneActions", "PhoneQuestion", "RealPhoneActions", "NightCallButton", "Switch", "ScreenActions")

class BundleNode(val type: String, internal val raw: JsonObject) {
    /** 문자열이 아닌 visible·forEach 는 식 오류로 본다(null 로 두면 항상 그림). */
    internal fun exprField(key: String): String? =
        raw[key]?.let { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content ?: throw ExprTypeError("$key 는 식 문자열이다") }

    val fallback: BundleNode? get() = (raw["fallback"] as? JsonObject)?.let(::parseNode)
    val children: List<BundleNode>? get() = (raw["children"] as? JsonArray)?.mapNotNull { (it as? JsonObject)?.let(::parseNode) }
    val alias: String? get() = (raw["as"] as? JsonPrimitive)?.contentOrNull
}

internal fun parseNode(o: JsonObject): BundleNode? {
    val type = (o["type"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
    return BundleNode(type, o)
}

class Bundle(val schema: Int?, val name: String, val version: Int, val root: BundleNode?)

private val json = Json

/** 번들 JSON 을 읽는다. 읽을 수 없는 문서(JSON 이 아니거나 객체가 아님)는 null. `scripts` 는 무시한다. */
fun parseBundle(text: String): Bundle? {
    val el: JsonElement = try {
        json.parseToJsonElement(text)
    } catch (_: Exception) {
        return null
    }
    val o = el as? JsonObject ?: return null
    return Bundle(
        schema = (o["schema"] as? JsonPrimitive)?.intOrNull,
        name = (o["name"] as? JsonPrimitive)?.contentOrNull ?: "",
        version = (o["version"] as? JsonPrimitive)?.intOrNull ?: 0,
        root = (o["root"] as? JsonObject)?.let(::parseNode),
    )
}

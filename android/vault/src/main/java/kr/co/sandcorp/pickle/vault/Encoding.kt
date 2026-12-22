package kr.co.sandcorp.pickle.vault

import java.util.Base64
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.longOrNull

/** `code` 는 업스트림 `ProtocolError` 의 이름이다. 메시지에 값·키를 싣지 않는다. */
class VaultCryptoException(val code: String) : RuntimeException(code) {
    companion object {
        const val RECORD_INVALID = "record_invalid"
        const val UNSUPPORTED_VERSION = "unsupported_version"
        const val INVALID_REQUEST = "invalid_request"
        const val BAD_SIGNATURE = "bad_signature"
        const val OPEN_FAILED = "open_failed"
    }
}

internal fun fail(code: String): Nothing = throw VaultCryptoException(code)

/** base64url, 채움 없음. 푸는 쪽은 한 가지 표기만 받는다. */
object B64u {
    fun encode(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

    fun decode(text: String): ByteArray? {
        val bytes = try {
            Base64.getUrlDecoder().decode(text)
        } catch (_: IllegalArgumentException) {
            return null
        }
        return bytes.takeIf { encode(it) == text }
    }

    internal fun decode(text: String, size: Int, code: String): ByteArray =
        decode(text)?.takeIf { it.size == size } ?: fail(code)
}

internal fun hex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it) }

/** 서명·암호화하는 JSON 은 공백 없이, 넣은 키 순서로 쓴다. */
internal fun jsonBytes(element: JsonElement): ByteArray = Json.encodeToString(JsonElement.serializer(), element).toByteArray(Charsets.UTF_8)

internal fun parseJsonObject(bytes: ByteArray, code: String): JsonObject =
    try {
        Json.parseToJsonElement(bytes.toString(Charsets.UTF_8)) as? JsonObject
    } catch (_: IllegalArgumentException) {
        null
    } ?: fail(code)

internal fun JsonObject.text(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

internal fun JsonObject.long(key: String): Long? = (this[key] as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull

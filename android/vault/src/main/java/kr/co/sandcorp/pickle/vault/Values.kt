package kr.co.sandcorp.pickle.vault

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** 값을 쓸 수 있는 곳. 업스트림 `"any"` 또는 1~8곳. */
sealed interface Sites {
    data object Everywhere : Sites

    data class Places(val places: List<String>) : Sites
}

class NamedSecret(val name: String, val sites: Sites, val source: String, val value: String) {
    override fun toString(): String = "NamedSecret(name=$name)"
}

/** 이름·장소·값의 문법과 기록 평문. 업스트림 `vault.rs` 와 같은 판정을 한다. */
object VaultValues {
    private const val STORED_BYTES = 12_000
    private const val ONE_TIME_BYTES = 1_024
    private const val SECRET_PLAINTEXT_BYTES = 12_272
    private val PADDED_BYTES = intArrayOf(256, 512, 1024, 2048, 4096, 8192, SECRET_PLAINTEXT_BYTES)
    private val NAME = Regex("[A-Z][A-Z0-9_]{0,63}")
    private val LABEL = Regex("[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?")
    private val PHONE = Regex("tel:\\+[1-9][0-9]{6,14}")

    fun isName(text: String): Boolean = NAME.matches(text)

    /** 소문자 DNS 이름, 라벨 둘 이상, 끝 라벨은 글자로 시작(IP 주소가 아니다). */
    fun isHost(host: String): Boolean {
        val labels = host.split('.')
        return host.length <= 253 && labels.size >= 2 && labels.all(LABEL::matches) && labels.last()[0] in 'a'..'z'
    }

    fun isPhone(text: String): Boolean = PHONE.matches(text)

    fun isStoredValue(value: String): Boolean =
        isText(value) && '\u0000' !in value && value.toByteArray().size in 1..STORED_BYTES

    fun isOneTimeValue(value: String): Boolean =
        isText(value) && value.none(Char::isISOControl) && value.toByteArray().size in 1..ONE_TIME_BYTES

    // 짝 없는 대리 문자는 UTF-8 로 쓰면 다른 값이 된다.
    private fun isText(value: String): Boolean = Charsets.UTF_8.newEncoder().canEncode(value)

    fun isSites(sites: Sites): Boolean = when (sites) {
        Sites.Everywhere -> true
        is Sites.Places -> sites.places.size in 1..8 &&
            sites.places.distinct().size == sites.places.size &&
            sites.places.all { isHost(it) || isPhone(it) }
    }

    /** `vault_password`·`vault_totp` 의 평문 `{"value":...}` */
    fun valuePlaintext(value: String): ByteArray {
        require(isStoredValue(value)) { "저장할 수 없는 값이다" }
        return jsonBytes(buildJsonObject { put("value", value) })
    }

    fun cardPlaintext(number: String, cvc: String): ByteArray {
        require(number.isNotEmpty() && cvc.isNotEmpty()) { "카드 번호와 CVC 가 필요하다" }
        return jsonBytes(buildJsonObject {
            put("number", number)
            put("cvc", cvc)
        })
    }

    /** `vault_secret` 의 평문. 길이가 정한 단계 중 하나가 되게 `pad` 를 붙인다. */
    fun secretPlaintext(value: String, name: String, sites: Sites): ByteArray {
        require(isName(name) && isStoredValue(value) && isSites(sites)) { "저장할 수 없는 값·이름·장소다" }
        fun written(pad: Int): ByteArray = jsonBytes(buildJsonObject {
            put("value", value)
            put("name", name)
            put("sites", sitesJson(sites))
            put("source", "device")
            put("pad", ".".repeat(pad))
        })

        val unpadded = written(0).size
        val padded = PADDED_BYTES.firstOrNull { it >= unpadded } ?: throw IllegalArgumentException("값이 너무 길다")
        return written(padded - unpadded)
    }

    fun readNamedSecret(plaintext: ByteArray): NamedSecret {
        val invalid = VaultCryptoException.RECORD_INVALID
        if (plaintext.size > SECRET_PLAINTEXT_BYTES) fail(invalid)
        val json = parseJsonObject(plaintext, invalid)
        val name = json.text("name")?.takeIf(::isName) ?: fail(invalid)
        val sites = readSites(json["sites"]) ?: fail(invalid)
        val source = json.text("source")?.takeIf { it == "device" || it == "operator" } ?: fail(invalid)
        return NamedSecret(name, sites, source, json.text("value") ?: fail(invalid))
    }

    /** 평문의 글자 필드 하나(`value`, `number`, `cvc`). */
    fun readMember(plaintext: ByteArray, member: String): String =
        parseJsonObject(plaintext, VaultCryptoException.RECORD_INVALID).text(member) ?: fail(VaultCryptoException.RECORD_INVALID)

    internal fun readSites(json: JsonElement?): Sites? {
        val sites = when (json) {
            is JsonPrimitive -> Sites.Everywhere.takeIf { json.isString && json.content == "any" }
            is JsonArray -> Sites.Places(json.map { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content ?: return null })
            is JsonObject, null -> null
        }
        return sites?.takeIf(::isSites)
    }

    internal fun sitesJson(sites: Sites): JsonElement = when (sites) {
        Sites.Everywhere -> JsonPrimitive("any")
        is Sites.Places -> JsonArray(sites.places.map(::JsonPrimitive))
    }
}

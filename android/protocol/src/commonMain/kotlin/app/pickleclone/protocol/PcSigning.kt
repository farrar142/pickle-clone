package app.pickleclone.protocol

import kotlin.io.encoding.Base64
import app.pickleclone.crypto.constantTimeEquals
import app.pickleclone.crypto.hmacSha256
import app.pickleclone.crypto.sha256
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/*
 * PC 연결의 서명·해시 형식(명세 08 §5·§8). 서버의 `server/packages/pc-protocol` 과 같은 바이트를 내야 하며
 * 두 쪽이 `schema/fixtures/pc/vectors.json` 으로 맞춰 본다.
 */

/** 폰의 서명 열쇠(ECDSA P-256). 비밀 열쇠는 구현 밖으로 나오지 않는다. */
interface PhoneKey {
    /** SPKI DER 의 base64url. */
    val publicKey: String

    /** `SHA256withECDSA`(DER) 서명의 base64url. */
    fun sign(text: String): String
}

private val URL_BASE64 = Base64.UrlSafe.withPadding(Base64.PaddingOption.ABSENT_OPTIONAL)

fun base64Url(bytes: ByteArray): String = URL_BASE64.encode(bytes)

internal fun base64UrlBytes(text: String): ByteArray = URL_BASE64.decode(text)

/** 키는 UTF-16 코드 단위 순서, 공백 없음, 수는 안전한 정수만. */
fun canonicalJson(value: JsonElement): String = StringBuilder().also { write(it, value) }.toString()

private const val MAX_SAFE = 9_007_199_254_740_991L

private val NUMBER = Regex("""([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d{1,4}))?""")

/** 수 글자(`12`, `1.0`, `1e3`)를 안전한 정수의 글자로 바꾼다. 소수나 범위 밖이면 예외. */
private fun safeInteger(text: String): String {
    val (sign, whole, fraction, exponent) = requireNotNull(NUMBER.matchEntire(text)) { "수가 아니다" }.destructured
    require(whole.isNotEmpty() || fraction.isNotEmpty()) { "수가 아니다" }
    val digits = (whole + fraction).trimStart('0')
    if (digits.isEmpty()) return "0"
    val shift = exponent.ifEmpty { "0" }.toInt() - fraction.length
    val integer = if (shift >= 0) {
        require(digits.length + shift <= 16) { "정수가 아니다" }
        digits + "0".repeat(shift)
    } else {
        require(digits.length > -shift && digits.takeLast(-shift).all { it == '0' }) { "정수가 아니다" }
        digits.dropLast(-shift)
    }
    require(integer.length <= 16 && integer.toLong() <= MAX_SAFE) { "정수가 아니다" }
    return if (sign == "-") "-$integer" else integer
}

private fun write(out: StringBuilder, value: JsonElement) {
    when (value) {
        JsonNull -> out.append("null")
        is JsonPrimitive -> when {
            value.isString -> quote(out, value.content)
            value.content == "true" || value.content == "false" -> out.append(value.content)
            else -> {
                out.append(safeInteger(value.content))
            }
        }
        is JsonArray -> {
            out.append('[')
            value.forEachIndexed { i, v ->
                if (i > 0) out.append(',')
                write(out, v)
            }
            out.append(']')
        }
        is JsonObject -> {
            out.append('{')
            value.keys.sorted().forEachIndexed { i, k ->
                if (i > 0) out.append(',')
                quote(out, k)
                out.append(':')
                write(out, value.getValue(k))
            }
            out.append('}')
        }
    }
}

private fun quote(out: StringBuilder, s: String) {
    out.append('"')
    var i = 0
    while (i < s.length) {
        val c = s[i]
        when {
            c == '"' -> out.append("\\\"")
            c == '\\' -> out.append("\\\\")
            c == '\b' -> out.append("\\b")
            c == '\t' -> out.append("\\t")
            c == '\n' -> out.append("\\n")
            c.code == 0x0C -> out.append("\\f")
            c == '\r' -> out.append("\\r")
            c.code < 0x20 -> out.append("\\u").append(c.code.toString(16).padStart(4, '0'))
            c.isHighSurrogate() -> {
                require(i + 1 < s.length && s[i + 1].isLowSurrogate()) { "짝 없는 surrogate 가 들었다" }
                out.append(c).append(s[++i])
            }
            c.isLowSurrogate() -> throw IllegalArgumentException("짝 없는 surrogate 가 들었다")
            else -> out.append(c)
        }
        i++
    }
    out.append('"')
}

internal fun message(kind: String, vararg fields: Any?): String = "pickle.pc.v1.$kind\n" + canonicalJson(
    JsonArray(
        fields.map {
            when (it) {
                null -> JsonNull
                is JsonElement -> it
                is Number -> JsonPrimitive(it)
                else -> JsonPrimitive(it as String)
            }
        },
    ),
)

private fun sha256Text(text: String): String = base64Url(sha256(text.encodeToByteArray()))

/** 입력 전체의 해시. 앱은 받은 입력에서 스스로 계산한다. */
fun inputHash(input: JsonElement): String = sha256Text(canonicalJson(input))

data class ApprovalStatement(
    val pcId: String,
    val taskId: String,
    val seq: Long,
    val tool: String,
    val inputHash: String,
    val folder: String,
    val nonce: String,
    val expiresAt: Long,
    /** 있으면 「실행」이 이 일의 바깥 글을 이 번호까지 푼다(명세 08 §10). */
    val outside: Long? = null,
    /** 내 탭 카드에 보이는 대상. 서명에 담는다(명세 08 §8). */
    val targets: List<PcTab>? = null,
    /** 비밀 값을 넣는 명령. 경고를 보인 화면의 서명만 PC 가 받는다. */
    val secrets: Boolean = false,
)

/** 카드의 탭 하나: PC 가 본 제목과 주소(출처와 경로). */
data class PcTab(val tab: Long, val title: String, val url: String)

private fun tabsJson(tabs: List<PcTab>) = JsonArray(tabs.map { JsonArray(listOf(JsonPrimitive(it.tab), JsonPrimitive(it.title), JsonPrimitive(it.url))) })

fun approvalMessage(s: ApprovalStatement): String =
    if (s.secrets) {
        message("approve-secrets", s.pcId, s.taskId, s.seq, s.tool, s.inputHash, s.folder, s.nonce, s.expiresAt, s.outside)
    } else if (s.targets != null) {
        message("approve-tabs", s.pcId, s.taskId, s.seq, s.tool, s.inputHash, s.folder, s.nonce, s.expiresAt, tabsJson(s.targets), s.outside)
    } else if (s.outside == null) {
        message("approve", s.pcId, s.taskId, s.seq, s.tool, s.inputHash, s.folder, s.nonce, s.expiresAt)
    } else {
        message("approve-release", s.pcId, s.taskId, s.seq, s.tool, s.inputHash, s.folder, s.nonce, s.expiresAt, s.outside)
    }

fun capMessage(c: PcCap): String = message("cap", c.pcId, c.userId, c.level, c.serial, c.issuedAt)

fun pairPcMacMessage(pcPublicKey: String): String = message("pair-pc", pcPublicKey)

fun pairPhoneMacMessage(pcId: String, pcPublicKey: String, phonePublicKey: String, userId: String, displayName: String): String =
    message("pair-phone", pcId, pcPublicKey, phonePublicKey, userId, displayName)

private const val PAIR_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
const val PAIR_CODE_LENGTH = 16

/** 사람이 넣은 코드: 대문자로, 빈칸·`-` 는 뺀다. 꼴이 아니면 null. */
fun normalizePairCode(raw: String): String? {
    val code = raw.uppercase().filterNot { it.isWhitespace() || it == '-' }
    return code.takeIf { it.length == PAIR_CODE_LENGTH && it.all { c -> c in PAIR_CODE_ALPHABET } }
}

/** PC 창의 QR(`PICKLE:<코드>`)에서 코드를 꺼낸다. 다른 QR 이면 null. */
fun pairCodeFromQr(text: String): String? = if (text.startsWith("PICKLE:")) normalizePairCode(text.removePrefix("PICKLE:")) else null

/** 서버에는 코드 대신 이것만 보낸다. [code] 는 [normalizePairCode] 를 지난 값. */
fun pairCodeHash(code: String): String = sha256Text("pickle.pc.v1.code\n$code")

fun pairMac(code: String, text: String): String {
    return base64Url(hmacSha256(code.encodeToByteArray(), text.encodeToByteArray()))
}

fun sameMac(a: String, b: String): Boolean = constantTimeEquals(a.encodeToByteArray(), b.encodeToByteArray())

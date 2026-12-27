package app.pickleclone.vault

import app.pickleclone.crypto.randomBytes
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** 접근 기록 이름의 갈래: 설정 기록과 사용 기록. */
enum class LogFamily(val wire: String) { SETTING("s"), EVENT("e") }

/** `POST /v1/vault/log/list` 의 `request`. 답은 물은 nonce·갈래·범위와 맞는지 확인하므로 [openList] 가 여기에 있다. */
class ListRequest internal constructor(
    val request: SignedMessage,
    val nonce: String,
    private val keyId: String,
    val family: LogFamily,
    private val after: String,
    private val untilMs: Long,
) {
    /**
     * `log/list` 답의 `statement` 를 확인한다. 서명·nonce·키·범위가 하나라도 다르면 [VaultCryptoException] 이고
     * 그때는 기록을 불러오지 못한 것이다.
     */
    fun openList(node: VerifiedNode, statement: SignedMessage): LogList {
        val json = parseJsonObject(openNodeSigned(node, "pickle.secure.v4.statement\n", statement), INVALID)
        if (json.long("v") != 4L) fail(VaultCryptoException.UNSUPPORTED_VERSION)
        if (json.text("type") != "list" || json.text("node") != node.id || json.text("nonce") != nonce ||
            json.text("key_id") != keyId || json.text("family") != family.wire ||
            json.text("after") != after || json.long("until_ms") != untilMs
        ) {
            fail(INVALID)
        }
        val names = (json["names"] as? JsonArray)?.map { (it as? JsonPrimitive)?.takeIf { name -> name.isString }?.content ?: fail(INVALID) }
            ?: fail(INVALID)
        val complete = (json["complete"] as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toBooleanStrictOrNull() ?: fail(INVALID)
        val timeMs = json.long("time_ms")?.takeIf { it in 1..MAX_INTEGER } ?: fail(INVALID)
        val scanned = json.text("scanned") ?: names.lastOrNull() ?: after
        // 이름도 끝도 없이 제자리인 쪽은 목록에 대해 아무것도 말하지 않는다.
        if (!complete && names.isEmpty() && scanned == after) fail(INVALID)
        return LogList(names, complete, scanned, timeMs)
    }

    private companion object {
        const val INVALID = VaultCryptoException.INVALID_REQUEST
    }
}

/**
 * 확인한 목록 한 쪽. [names] 는 접두어를 뗀 이름(최신부터), [timeMs] 는 노드의 시각.
 * [complete] 가 아니면 [scanned] 를 `after` 로 다음 쪽을 묻는다.
 */
class LogList(val names: List<String>, val complete: Boolean, val scanned: String, val timeMs: Long)

object ListRequests {
    /** `after` 는 앞 답의 `scanned`, `sift` 는 tag 가 맞지 않는 이름을 노드가 거르게 한다. */
    fun sign(
        keys: AccountKeys,
        family: LogFamily,
        after: String = "",
        untilMs: Long = 0,
        maxNames: Int = 1_000,
        sift: Boolean = true,
        nonce: ByteArray = randomBytes(16),
    ): ListRequest {
        require(nonce.size in 16..64 && maxNames in 1..5_000 && utf8(after).size <= 1_024 && untilMs in 0..MAX_INTEGER)
        val body = jsonBytes(buildJsonObject {
            put("v", 4)
            put("type", "list_request")
            put("nonce", B64u.encode(nonce))
            put("sign_pk", keys.signPk)
            put("family", family.wire)
            put("after", after)
            put("until_ms", untilMs)
            put("max_names", maxNames)
            put("sift", sift)
        })
        val signature = keys.sign("pickle.secure.v4.list-request\n", body)
        val message = SignedMessage(B64u.encode(body), B64u.encode(signature))
        return ListRequest(message, B64u.encode(nonce), keys.keyId, family, after, untilMs)
    }
}

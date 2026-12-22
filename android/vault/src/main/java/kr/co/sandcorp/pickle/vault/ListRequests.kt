package kr.co.sandcorp.pickle.vault

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** 접근 기록 이름의 갈래: 설정 기록과 사용 기록. */
enum class LogFamily(val wire: String) { SETTING("s"), EVENT("e") }

/** `POST /v1/vault/log/list` 의 `request`. 답의 확인은 nonce 를 맞춰야 하므로 [nonce] 를 들고 있는다. */
class ListRequest(val request: SignedMessage, val nonce: String)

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
        require(nonce.size in 16..64 && maxNames in 1..5_000 && after.toByteArray().size <= 1_024 && untilMs in 0..MAX_INTEGER)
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
        return ListRequest(SignedMessage(B64u.encode(body), B64u.encode(signature)), B64u.encode(nonce))
    }
}

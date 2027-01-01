package app.pickleclone.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// 금융 계좌(읽기, 명세 21 §16.36). 서버의 `finance.ts` 와 같은 꼴이다.

@Serializable
data class FinanceAccount(val name: String, val kind: String, val last4: String)

@Serializable
data class FinanceConnection(
    val id: String,
    val institution: String,
    /** `connected` · `reconnect` · `disconnecting` */
    val status: String,
    val accounts: List<FinanceAccount> = emptyList(),
    val peerShare: String = "never",
)

@Serializable
data class Finance(val available: Boolean = false, val connections: List<FinanceConnection> = emptyList())

@Serializable
private data class FinanceStart(val url: String)

/** 옛 서버에는 없다(404). */
suspend fun PickleApi.finance(accessToken: String): ApiResult<Finance> =
    get("v1/finance", accessToken) { WireJson.decodeFromString(Finance.serializer(), it) }

suspend fun PickleApi.startFinance(accessToken: String, appChallenge: String): ApiResult<String> {
    val body = buildJsonObject {
        put("appChallenge", appChallenge)
        platform?.let { put("platform", it) }
    }
    return post("v1/finance/start", body.toString(), accessToken) { WireJson.decodeFromString<FinanceStart>(it).url }
}

suspend fun PickleApi.completeFinance(accessToken: String, ticket: String, appVerifier: String): ApiResult<Unit> {
    val body = buildJsonObject { put("ticket", ticket); put("appVerifier", appVerifier) }
    return post("v1/finance/complete", body.toString(), accessToken) { }
}

suspend fun PickleApi.setFinancePeerShare(accessToken: String, id: String, share: String): ApiResult<Unit> =
    patch("v1/finance/$id", JsonObject(mapOf("peerShare" to JsonPrimitive(share))).toString(), accessToken) {}

suspend fun PickleApi.disconnectFinance(accessToken: String, id: String): ApiResult<Unit> =
    delete("v1/finance/$id", accessToken) { }

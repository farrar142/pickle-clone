package kr.co.sandcorp.pickle.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody

// 타입은 서버의 `packages/protocol/src/connect.ts` 를 따른다(명세 06 §11).

@Serializable
data class ConnectionSync(val status: String, val done: Int = 0, val total: Int = 0)

/** 동의 때 받은 쪽. */
@Serializable
data class Granted(val mail: Boolean, val calendar: Boolean)

/** [status] 는 `connected`·`reconnect`·`disconnecting`. [granted] 를 보내지 않는 서버에서는 null. */
@Serializable
data class Connection(
    val id: String,
    val provider: String,
    val accountEmail: String,
    val mailOn: Boolean,
    val calendarOn: Boolean,
    val status: String,
    val sync: ConnectionSync? = null,
    val granted: Granted? = null,
)

/** 연결 기능이 꺼져 있으면 둘 다 빈 목록이다. */
@Serializable
data class Connections(val available: List<String> = emptyList(), val connections: List<Connection> = emptyList())

@Serializable
private data class StartAnswer(val url: String)

private val JSON = "application/json; charset=utf-8".toMediaType()

suspend fun PickleApi.connections(accessToken: String): ApiResult<Connections> =
    send(authorizedGet("v1/connections", accessToken)) { WireJson.decodeFromString<Connections>(it) }

/** 열어야 하는 동의 주소. */
suspend fun PickleApi.startGoogleConnect(accessToken: String, appChallenge: String, connectionId: String?, actionId: String?): ApiResult<String> {
    val body = buildJsonObject {
        put("appChallenge", appChallenge)
        connectionId?.let { put("connectionId", it) }
        actionId?.let { put("actionId", it) }
    }
    return send(post("v1/connections/google/start", body.toString(), accessToken)) { WireJson.decodeFromString<StartAnswer>(it).url }
}

suspend fun PickleApi.completeGoogleConnect(accessToken: String, ticket: String, appVerifier: String): ApiResult<Unit> {
    val body = buildJsonObject { put("ticket", ticket); put("appVerifier", appVerifier) }
    return send(post("v1/connections/google/complete", body.toString(), accessToken)) { }
}

suspend fun PickleApi.connectNaver(accessToken: String, address: String, record: JsonObject, bind: String, connectionId: String?, actionId: String?): ApiResult<Unit> {
    val body = buildJsonObject {
        put("address", address)
        put("record", record)
        put("bind", bind)
        connectionId?.let { put("connectionId", it) }
        actionId?.let { put("actionId", it) }
    }
    return send(post("v1/connections/naver", body.toString(), accessToken)) { }
}

suspend fun PickleApi.switchConnection(accessToken: String, id: String, mailOn: Boolean? = null, calendarOn: Boolean? = null): ApiResult<Unit> {
    val body = buildJsonObject {
        mailOn?.let { put("mailOn", it) }
        calendarOn?.let { put("calendarOn", it) }
    }
    return send(authorizedGet("v1/connections/$id", accessToken).newBuilder().patch(body.toString().toRequestBody(JSON)).build()) { }
}

suspend fun PickleApi.disconnect(accessToken: String, id: String, deleteMemories: Boolean): ApiResult<Unit> {
    val request = authorizedGet("v1/connections/$id", accessToken)
    val url = if (deleteMemories) request.url.newBuilder().addQueryParameter("memories", "delete").build() else request.url
    return send(request.newBuilder().url(url).delete().build()) { }
}

suspend fun PickleApi.cancelSync(accessToken: String, id: String): ApiResult<Unit> =
    send(post("v1/connections/$id/sync/cancel", "{}", accessToken)) { }

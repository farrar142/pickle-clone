package app.pickleclone.protocol

import io.ktor.http.HttpMethod
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// 타입은 서버의 `packages/protocol/src/connect.ts` 를 따른다(명세 06 §11).

@Serializable
data class ConnectionSync(val status: String, val done: Int = 0, val total: Int = 0)

/** 동의 때 받은 쪽. */
@Serializable
data class Granted(val mail: Boolean, val calendar: Boolean, val drive: Boolean? = null)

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
    /** `never`·`by_level`(명세 18 §8). */
    val peerShare: String? = null,
    /** 동작별 `allow`·`ask`(명세 21 §7). 옛 서버에서는 null. */
    val actions: Map<String, String>? = null,
    val driveOn: Boolean = false,
)

/** 연결 기능이 꺼져 있으면 둘 다 빈 목록이다. [reader] 는 원문을 읽는 모델(`stub`·`local`·`gemini`·`anthropic`·`bridge`)이고, 알리지 않는 서버에서는 null. */
@Serializable
data class Connections(val available: List<String> = emptyList(), val connections: List<Connection> = emptyList(), val reader: String? = null, val phoneActions: Map<String, String>? = null, val naverNode: Boolean = false, val naverSetup: NaverSetupState? = null)

/** 네이버 설정 맡기기를 쓸 수 있는 서버의 답. [taskId] 는 진행 중인 설정 작업. */
@Serializable
data class NaverSetupState(val taskId: String? = null)

@Serializable
private data class StartAnswer(val url: String)

suspend fun PickleApi.connections(accessToken: String): ApiResult<Connections> =
    get("v1/connections", accessToken) { WireJson.decodeFromString<Connections>(it) }

/** 열어야 하는 동의 주소. */
suspend fun PickleApi.startConnect(accessToken: String, provider: String, appChallenge: String, connectionId: String?, actionId: String?): ApiResult<String> {
    val body = buildJsonObject {
        put("appChallenge", appChallenge)
        connectionId?.let { put("connectionId", it) }
        actionId?.let { put("actionId", it) }
        platform?.let { put("platform", it) }
    }
    return post("v1/connections/$provider/start", body.toString(), accessToken) { WireJson.decodeFromString<StartAnswer>(it).url }
}

suspend fun PickleApi.completeConnect(accessToken: String, provider: String, ticket: String, appVerifier: String): ApiResult<Unit> {
    val body = buildJsonObject { put("ticket", ticket); put("appVerifier", appVerifier) }
    return post("v1/connections/$provider/complete", body.toString(), accessToken) { }
}

suspend fun PickleApi.connectNaver(accessToken: String, email: String, record: JsonObject, bind: String, connectionId: String?, actionId: String?): ApiResult<Unit> {
    val body = buildJsonObject {
        put("email", email)
        put("record", record)
        put("bind", bind)
        connectionId?.let { put("connectionId", it) }
        actionId?.let { put("actionId", it) }
    }
    return post("v1/connections/naver", body.toString(), accessToken) { }
}

suspend fun PickleApi.startNaverSetup(accessToken: String, actionId: String?): ApiResult<NaverSetupState> {
    val body = buildJsonObject { actionId?.let { put("actionId", it) } }
    return post("v1/connections/naver/setup", body.toString(), accessToken) { WireJson.decodeFromString<NaverSetupState>(it) }
}

suspend fun PickleApi.switchConnection(accessToken: String, id: String, mailOn: Boolean? = null, calendarOn: Boolean? = null, driveOn: Boolean? = null): ApiResult<Unit> {
    val body = buildJsonObject {
        mailOn?.let { put("mailOn", it) }
        calendarOn?.let { put("calendarOn", it) }
        driveOn?.let { put("driveOn", it) }
    }
    return patch("v1/connections/$id", body.toString(), accessToken) { }
}

private fun actionBody(action: String, mode: String) = buildJsonObject { put("actions", buildJsonObject { put(action, mode) }) }.toString()

suspend fun PickleApi.setActionMode(accessToken: String, id: String, action: String, mode: String): ApiResult<Unit> =
    patch("v1/connections/$id", actionBody(action, mode), accessToken) { }

/** 휴대폰 캘린더의 동작별 설정. */
suspend fun PickleApi.setPhoneActionMode(accessToken: String, action: String, mode: String): ApiResult<Unit> =
    patch("v1/connections/phone", actionBody(action, mode), accessToken) { }

suspend fun PickleApi.disconnect(accessToken: String, id: String, deleteMemories: Boolean): ApiResult<Unit> {
    val query = if (deleteMemories) mapOf("memories" to "delete") else emptyMap()
    return call(HttpMethod.Delete, endpoint("v1/connections/$id", query = query), accessToken) { }
}

suspend fun PickleApi.cancelSync(accessToken: String, id: String): ApiResult<Unit> =
    post("v1/connections/$id/sync/cancel", "{}", accessToken) { }

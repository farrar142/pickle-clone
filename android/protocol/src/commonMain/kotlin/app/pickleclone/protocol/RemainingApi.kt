package app.pickleclone.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// 타입은 서버의 `packages/protocol/src/remaining.ts` 를 따른다(명세 18 §11).

/** 답장이 가리키는 말 한 줄. */
@Serializable
data class ReplyQuote(val messageId: String, val seq: Long? = null, val text: String, val deleted: Boolean = false)

@Serializable
data class Features(val documents: Boolean = false, val imageGeneration: Boolean = false, val mediaReading: Boolean = false)

/** [status] 는 `none`·`connected`·`reconnect`, [auth] 는 `oauth`·`token`. */
@Serializable
data class McpServer(val id: String, val name: String, val auth: String, val status: String)

@Serializable
data class McpServers(val servers: List<McpServer> = emptyList())

/** [url] 이 있으면 브라우저로 연다. */
@Serializable
data class McpConnect(val url: String? = null)

suspend fun PickleApi.features(accessToken: String): ApiResult<Features> =
    get("v1/features", accessToken) { WireJson.decodeFromString<Features>(it) }

suspend fun PickleApi.rewind(accessToken: String, messageId: String): ApiResult<Unit> =
    post("v1/messages/$messageId/rewind", "{}", accessToken) { }

suspend fun PickleApi.voicePreview(accessToken: String, voice: String, lang: String): ApiResult<ByteArray> =
    getBytes("v1/pickle/voice/$voice/preview", accessToken, mapOf("lang" to lang))

suspend fun PickleApi.setPeerShare(accessToken: String, connectionId: String, peerShare: String): ApiResult<Unit> =
    patch("v1/connections/$connectionId", buildJsonObject { put("peerShare", peerShare) }.toString(), accessToken) { }

suspend fun PickleApi.mcpServers(accessToken: String): ApiResult<McpServers> =
    get("v1/mcp/servers", accessToken) { WireJson.decodeFromString<McpServers>(it) }

suspend fun PickleApi.connectMcp(accessToken: String, serverId: String, appChallenge: String? = null, token: String? = null): ApiResult<McpConnect> {
    val body = buildJsonObject {
        appChallenge?.let { put("appChallenge", it) }
        token?.let { put("token", it) }
    }
    return post("v1/mcp/$serverId/connect", body.toString(), accessToken) { WireJson.decodeFromString<McpConnect>(it) }
}

suspend fun PickleApi.completeMcp(accessToken: String, ticket: String, appVerifier: String): ApiResult<Unit> {
    val body = buildJsonObject { put("ticket", ticket); put("appVerifier", appVerifier) }
    return post("v1/mcp/complete", body.toString(), accessToken) { }
}

suspend fun PickleApi.disconnectMcp(accessToken: String, serverId: String): ApiResult<Unit> =
    delete("v1/mcp/$serverId", accessToken) { }

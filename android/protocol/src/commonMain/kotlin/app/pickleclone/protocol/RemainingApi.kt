package app.pickleclone.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// 타입은 서버의 `packages/protocol/src/remaining.ts` 를 따른다(명세 18 §11).

/** 답장이 가리키는 말 한 줄. */
@Serializable
data class ReplyQuote(val messageId: String, val seq: Long? = null, val text: String, val deleted: Boolean = false, val role: String? = null)

@Serializable
data class ReactionRequest(val emoji: String, val on: Boolean)

@Serializable
data class Features(val documents: Boolean = false, val imageGeneration: Boolean = false, val mediaReading: Boolean = false, val pickleLook: Boolean = false, val mcpUserServers: Boolean = false, val vaultForgotId: Boolean = false, val connectRequests: Boolean = false, val mcpServerBrowser: Boolean = false, val connectCatalog: Boolean = false)

/** 직접 추가한 서버의 읽기 도구. */
@Serializable
data class McpReadTool(val name: String, val title: String, val hash: String, val allowed: Boolean = false, val description: String = "")

/** 읽기라고 알리지 않아 매번 묻는 도구. */
@Serializable
data class McpToolInfo(val name: String, val title: String, val description: String = "")

@Serializable
data class McpAllowedTool(val name: String, val hash: String)

@Serializable
private data class McpAllowedBody(val tools: List<McpAllowedTool>)

/** `connected`·`oauth`·`device`·`token`·`pending`(저장한 키를 확인하는 중) 가운데 하나를 [kind] 에 담는다. */
@Serializable
data class McpUserConnect(val kind: String, val serverId: String? = null, val url: String? = null, val userCode: String? = null, val verificationUri: String? = null, val expiresAt: String? = null, val authHost: String? = null)

/** [status] 는 `none`·`connected`·`reconnect`, [auth] 는 `oauth`·`token`·`device`·`none`. */
@Serializable
data class McpServer(val id: String, val name: String, val auth: String, val status: String, val user: Boolean = false, val host: String? = null, val description: String? = null, val readTools: List<McpReadTool> = emptyList(), val skippedTools: Int = 0, val askTools: List<McpToolInfo> = emptyList(), val peerShare: String? = null)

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

/** 목록에 없는 서비스의 연결을 부탁한다. */
suspend fun PickleApi.requestConnection(accessToken: String, name: String): ApiResult<Unit> =
    post("v1/connection-requests", buildJsonObject { put("name", name) }.toString(), accessToken) { }

suspend fun PickleApi.setPeerShare(accessToken: String, connectionId: String, peerShare: String): ApiResult<Unit> =
    patch("v1/connections/$connectionId", buildJsonObject { put("peerShare", peerShare) }.toString(), accessToken) { }

suspend fun PickleApi.setMcpPeerShare(accessToken: String, serverId: String, peerShare: String): ApiResult<Unit> =
    patch("v1/mcp/$serverId", buildJsonObject { put("peerShare", peerShare) }.toString(), accessToken) { }

suspend fun PickleApi.setPhonebookPeerShare(accessToken: String, peerShare: String): ApiResult<Unit> =
    patch("v1/phonebook", buildJsonObject { put("peerShare", peerShare) }.toString(), accessToken) { }

suspend fun PickleApi.mcpServers(accessToken: String): ApiResult<McpServers> =
    get("v1/mcp/servers", accessToken) { WireJson.decodeFromString<McpServers>(it) }

suspend fun PickleApi.connectMcp(accessToken: String, serverId: String, appChallenge: String? = null, token: String? = null): ApiResult<McpConnect> {
    val body = buildJsonObject {
        appChallenge?.let { put("appChallenge", it) }
        token?.let { put("token", it) }
    }
    return post("v1/mcp/$serverId/connect", body.toString(), accessToken) { WireJson.decodeFromString<McpConnect>(it) }
}

/** 직접 추가한 서버를 다시 연결한다. 답은 [addUserMcp] 와 같다. */
suspend fun PickleApi.connectUserMcp(accessToken: String, serverId: String, appChallenge: String? = null, token: String? = null, serverBrowser: Boolean = false): ApiResult<McpUserConnect> {
    val body = buildJsonObject {
        appChallenge?.let { put("appChallenge", it) }
        token?.let { put("token", it) }
        if (serverBrowser) put("browser", "server")
    }
    return postWaiting("v1/mcp/$serverId/connect", body.toString(), accessToken) { WireJson.decodeFromString<McpUserConnect>(it) }
}

suspend fun PickleApi.completeMcp(accessToken: String, ticket: String, appVerifier: String): ApiResult<Unit> {
    val body = buildJsonObject { put("ticket", ticket); put("appVerifier", appVerifier) }
    return post("v1/mcp/complete", body.toString(), accessToken) { }
}

suspend fun PickleApi.disconnectMcp(accessToken: String, serverId: String): ApiResult<Unit> =
    delete("v1/mcp/$serverId", accessToken) { }

/** 확인 카드([actionId])에서 고른 서버를 추가한다. [secretId] 는 저장한 비밀 정보로 연결할 때다. */
suspend fun PickleApi.addUserMcp(accessToken: String, actionId: String, appChallenge: String? = null, token: String? = null, secretId: String? = null, serverBrowser: Boolean = false): ApiResult<McpUserConnect> {
    val body = buildJsonObject {
        put("actionId", actionId)
        appChallenge?.let { put("appChallenge", it) }
        token?.let { put("token", it) }
        secretId?.let { put("secretId", it) }
        if (serverBrowser) put("browser", "server")
    }
    return postWaiting("v1/mcp/user-servers", body.toString(), accessToken) { WireJson.decodeFromString<McpUserConnect>(it) }
}

suspend fun PickleApi.setMcpAllowed(accessToken: String, serverId: String, tools: List<McpAllowedTool>): ApiResult<Unit> =
    put("v1/mcp/user-servers/$serverId/allowed", WireJson.encodeToString(McpAllowedBody.serializer(), McpAllowedBody(tools)), accessToken) { }

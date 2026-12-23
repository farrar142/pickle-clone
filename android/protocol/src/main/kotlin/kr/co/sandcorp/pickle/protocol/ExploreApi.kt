package kr.co.sandcorp.pickle.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import okhttp3.Request

// 타입은 서버의 `packages/protocol/src/explore.ts` 를 따른다(명세 06 §11).

/** [group] 은 `popular`·`starter`·`suggestion`. [message] 가 「시작하기」로 보내는 글 전체다. */
@Serializable
data class ExploreCard(val id: String, val group: String, val title: String, val body: String, val message: String)

/** [pending] 이면 「제안」을 만드는 중이라 잠시 뒤 다시 받는다. */
@Serializable
data class Explore(val cards: List<ExploreCard> = emptyList(), val pending: Boolean = false, val refreshesLeft: Int = 0)

@Serializable
private data class ExploreStartRequest(val clientId: String)

suspend fun PickleApi.explore(accessToken: String): ApiResult<Explore> =
    send(authorizedGet("v1/explore", accessToken)) { WireJson.decodeFromString<Explore>(it) }

suspend fun PickleApi.refreshExplore(accessToken: String): ApiResult<Explore> =
    send(post("v1/explore/refresh", "{}", accessToken)) { WireJson.decodeFromString<Explore>(it) }

/** 같은 [clientId] 로 다시 부르면 말이 한 번만 들어간다. */
suspend fun PickleApi.startExplore(accessToken: String, cardId: String, clientId: String): ApiResult<Unit> =
    send(post("v1/explore/$cardId/start", WireJson.encodeToString(ExploreStartRequest(clientId)), accessToken)) { }

suspend fun PickleApi.dismissExplore(accessToken: String, cardId: String): ApiResult<Unit> {
    val url = baseUrl.newBuilder().addPathSegments("v1/explore/$cardId").build()
    return send(Request.Builder().url(url).header("Authorization", "Bearer $accessToken").delete().build()) { }
}

suspend fun PickleApi.restoreExplore(accessToken: String, cardId: String): ApiResult<Unit> =
    send(post("v1/explore/$cardId/restore", "{}", accessToken)) { }

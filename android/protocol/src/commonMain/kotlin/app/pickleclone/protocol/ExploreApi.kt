package app.pickleclone.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

// 타입은 서버의 `packages/protocol/src/explore.ts` 를 따른다(명세 06 §11).

/** [group] 은 `popular`·`starter`·`suggestion`. [message] 가 「시작하기」로 보내는 글 전체다. */
@Serializable
data class ExploreCard(val id: String, val group: String, val title: String, val body: String, val message: String, val category: String? = null, val liked: Boolean = false)

/** [pending] 이면 「제안」을 만드는 중이라 잠시 뒤 다시 받는다. */
@Serializable
data class Explore(val cards: List<ExploreCard> = emptyList(), val pending: Boolean = false, val refreshesLeft: Int = 0, val categoryCards: List<ExploreCard> = emptyList())

@Serializable
private data class ExploreStartRequest(val clientId: String)

suspend fun PickleApi.explore(accessToken: String): ApiResult<Explore> =
    get("v1/explore", accessToken) { WireJson.decodeFromString<Explore>(it) }

suspend fun PickleApi.refreshExplore(accessToken: String): ApiResult<Explore> =
    post("v1/explore/refresh", "{}", accessToken) { WireJson.decodeFromString<Explore>(it) }

/** 같은 [clientId] 로 다시 부르면 말이 한 번만 들어간다. */
suspend fun PickleApi.startExplore(accessToken: String, cardId: String, clientId: String): ApiResult<Unit> =
    post("v1/explore/$cardId/start", WireJson.encodeToString(ExploreStartRequest(clientId)), accessToken) { }

suspend fun PickleApi.dismissExplore(accessToken: String, cardId: String): ApiResult<Unit> {
    return delete("v1/explore/$cardId", accessToken) { }
}

suspend fun PickleApi.restoreExplore(accessToken: String, cardId: String): ApiResult<Unit> =
    post("v1/explore/$cardId/restore", "{}", accessToken) { }

suspend fun PickleApi.likeExplore(accessToken: String, cardId: String, liked: Boolean): ApiResult<Unit> =
    if (liked) post("v1/explore/$cardId/like", "{}", accessToken) { } else delete("v1/explore/$cardId/like", accessToken) { }

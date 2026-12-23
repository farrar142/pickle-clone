package kr.co.sandcorp.pickle.protocol

import kotlinx.serialization.Serializable

// 타입은 서버의 `packages/protocol/src/memories.ts` 를 따른다(명세 06 §11).

/** [source] 는 `gmail`·`naver`·`calendar`. [date] 는 다가오는 일의 날짜(`yyyy-MM-dd`). */
@Serializable
data class Memory(val id: String, val kind: String, val text: String, val source: String, val observedAt: String, val confirmed: Boolean, val date: String? = null)

@Serializable
private data class MemoriesResponse(val memories: List<Memory>)

suspend fun PickleApi.memories(accessToken: String): ApiResult<List<Memory>> =
    send(authorizedGet("v1/memories", accessToken)) { WireJson.decodeFromString<MemoriesResponse>(it).memories }

suspend fun PickleApi.confirmMemory(accessToken: String, id: String): ApiResult<Unit> =
    send(post("v1/memories/$id/confirm", "{}", accessToken)) { }

suspend fun PickleApi.deleteMemory(accessToken: String, id: String): ApiResult<Unit> =
    send(authorizedGet("v1/memories/$id", accessToken).newBuilder().delete().build()) { }

suspend fun PickleApi.deleteAllMemories(accessToken: String): ApiResult<Unit> =
    send(authorizedGet("v1/memories", accessToken).newBuilder().delete().build()) { }

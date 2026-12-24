package kr.co.sandcorp.pickle.protocol

import kotlinx.serialization.Serializable

// 타입은 서버의 `packages/protocol/src/rules.ts` 를 따른다(명세 08 §10).

/** 표시가 있는 허락 예외. [confirmable] 이 아니면 지우기만 된다. */
@Serializable
data class MarkedRule(val id: String, val text: String, val confirmable: Boolean)

@Serializable
private data class MarkedRulesResponse(val rules: List<MarkedRule>)

suspend fun PickleApi.markedRules(accessToken: String): ApiResult<List<MarkedRule>> =
    send(authorizedGet("v1/rules", accessToken)) { WireJson.decodeFromString<MarkedRulesResponse>(it).rules }

suspend fun PickleApi.confirmRule(accessToken: String, id: String): ApiResult<Unit> =
    send(post("v1/rules/$id/confirm", "{}", accessToken)) { }

suspend fun PickleApi.deleteRule(accessToken: String, id: String): ApiResult<Unit> =
    send(authorizedGet("v1/rules/$id", accessToken).newBuilder().delete().build()) { }

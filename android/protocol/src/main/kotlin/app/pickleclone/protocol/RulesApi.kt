package app.pickleclone.protocol

import kotlinx.serialization.Serializable

// 타입은 서버의 `packages/protocol/src/rules.ts` 를 따른다(명세 08 §10).

/** 표시가 있는 허락 예외. [confirmable] 이 아니면 지우기만 된다. */
@Serializable
data class MarkedRule(val id: String, val text: String, val confirmable: Boolean)

/** [rules] 는 표시가 있는 것, [paused] 는 비밀번호를 다시 정해 멈춘 것. 옛 서버는 [paused] 를 주지 않는다. */
@Serializable
data class RulesResponse(val rules: List<MarkedRule>, val paused: List<MarkedRule> = emptyList())

suspend fun PickleApi.rules(accessToken: String): ApiResult<RulesResponse> =
    send(authorizedGet("v1/rules", accessToken)) { WireJson.decodeFromString<RulesResponse>(it) }

/** 멈춘 것을 다시 켠다. 글 전체가 보이는 것만 된다. */
suspend fun PickleApi.resumeRule(accessToken: String, id: String): ApiResult<Unit> =
    send(post("v1/rules/$id/resume", "{}", accessToken)) { }

suspend fun PickleApi.confirmRule(accessToken: String, id: String): ApiResult<Unit> =
    send(post("v1/rules/$id/confirm", "{}", accessToken)) { }

suspend fun PickleApi.deleteRule(accessToken: String, id: String): ApiResult<Unit> =
    send(authorizedGet("v1/rules/$id", accessToken).newBuilder().delete().build()) { }

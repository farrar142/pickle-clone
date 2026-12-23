package kr.co.sandcorp.pickle.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

// 타입은 서버의 `packages/protocol/src/calls.ts` 를 따른다(명세 07 §13).

/** `GET /v1/calls/availability`. [blocked] 는 지금 걸 수 없는 까닭(오류 코드). */
@Serializable
data class CallAvailability(val enabled: Boolean = false, val blocked: String? = null)

/** `POST /v1/calls`. */
@Serializable
data class CallJoin(val callId: String, val url: String, val token: String)

/** [reason] 은 `user`(종료·탭 이동)·`phone`(일반 전화가 옴). */
@Serializable
private data class CallEndRequest(val reason: String)

suspend fun PickleApi.callAvailability(accessToken: String): ApiResult<CallAvailability> =
    send(authorizedGet("v1/calls/availability", accessToken)) { WireJson.decodeFromString<CallAvailability>(it) }

suspend fun PickleApi.createCall(accessToken: String): ApiResult<CallJoin> =
    send(post("v1/calls", "{}", accessToken)) { WireJson.decodeFromString<CallJoin>(it) }

/** 여러 번 불러도 같다. */
suspend fun PickleApi.endCall(accessToken: String, callId: String, reason: String): ApiResult<Unit> =
    send(post("v1/calls/$callId/end", WireJson.encodeToString(CallEndRequest(reason)), accessToken)) { }

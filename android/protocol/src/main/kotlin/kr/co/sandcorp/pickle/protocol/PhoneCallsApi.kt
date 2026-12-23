package kr.co.sandcorp.pickle.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

// 타입은 서버의 `packages/protocol/src/calls.ts` 를 따른다(명세 07 §13).

/** 연습 전화 하나. [status] 는 `calling`(거는 중)·`active`·`waiting_owner`·`completed` 등. */
@Serializable
data class PhoneCall(val id: String, val label: String = "", val status: String)

@Serializable
private data class PhoneCallList(val phoneCalls: List<PhoneCall>)

@Serializable
private data class PhoneCallDetail(val phoneCall: PhoneCall)

@Serializable
private data class PhoneScriptRequest(val script: String)

suspend fun PickleApi.phoneCalls(accessToken: String): ApiResult<List<PhoneCall>> =
    send(authorizedGet("v1/phone-calls", accessToken)) { WireJson.decodeFromString<PhoneCallList>(it).phoneCalls }

suspend fun PickleApi.phoneCall(accessToken: String, id: String): ApiResult<PhoneCall> =
    send(authorizedGet("v1/phone-calls/$id", accessToken)) { WireJson.decodeFromString<PhoneCallDetail>(it).phoneCall }

/** 거는 중이 아니면 409 `phone_ended`. */
suspend fun PickleApi.pickUpPhoneCall(accessToken: String, id: String): ApiResult<CallJoin> =
    send(post("v1/phone-calls/$id/pick-up", "{}", accessToken)) { WireJson.decodeFromString<CallJoin>(it) }

suspend fun PickleApi.declinePhoneCall(accessToken: String, id: String): ApiResult<Unit> =
    send(post("v1/phone-calls/$id/decline", "{}", accessToken)) { }

/** 끊기. 끝난 전화에 다시 불러도 된다. */
suspend fun PickleApi.endPhoneCall(accessToken: String, id: String): ApiResult<Unit> =
    send(post("v1/phone-calls/$id/end", "{}", accessToken)) { }

/** [script] 는 `accept`·`other_time`·`deposit`·`unknown`·`hangup`. */
suspend fun PickleApi.choosePhoneScript(accessToken: String, id: String, script: String): ApiResult<Unit> =
    send(post("v1/phone-calls/$id/script", WireJson.encodeToString(PhoneScriptRequest(script)), accessToken)) { }

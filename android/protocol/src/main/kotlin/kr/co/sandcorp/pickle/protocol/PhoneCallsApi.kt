package kr.co.sandcorp.pickle.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody

// 타입은 서버의 `packages/protocol/src/calls.ts` 를 따른다(명세 07 §13).

/** 연습 전화 하나. [status] 는 `calling`(거는 중)·`active`·`waiting_owner`·`completed` 등. */
@Serializable
data class PhoneCall(
    val id: String,
    val label: String = "",
    val status: String,
    /** 주인이 바꾼 이름. */
    val title: String? = null,
    val practice: Boolean = true,
    val archived: Boolean = false,
    val createdAt: String = "",
    /** 건 시각. 걸기 전이면 null. */
    val calledAt: String? = null,
) {
    val name: String get() = title?.takeIf { it.isNotBlank() } ?: label
}

/** 전화에서 주고받은 말. [speaker] 는 `pickle`·`other`. */
@Serializable
data class PhoneLine(val seq: Int, val speaker: String, val text: String)

@Serializable
data class PhoneCallDetail(val phoneCall: PhoneCall, val lines: List<PhoneLine> = emptyList())

@Serializable
private data class PhoneCallList(val phoneCalls: List<PhoneCall>)

@Serializable
private data class PhonePatch(val title: String? = null, val archived: Boolean? = null)

@Serializable
private data class PhoneAnswerRequest(val questionId: String, val text: String)

@Serializable
private data class PhoneScriptRequest(val script: String)

suspend fun PickleApi.phoneCalls(accessToken: String): ApiResult<List<PhoneCall>> =
    send(authorizedGet("v1/phone-calls", accessToken)) { WireJson.decodeFromString<PhoneCallList>(it).phoneCalls }

suspend fun PickleApi.phoneCall(accessToken: String, id: String): ApiResult<PhoneCall> =
    send(authorizedGet("v1/phone-calls/$id", accessToken)) { WireJson.decodeFromString<PhoneCallDetail>(it).phoneCall }

suspend fun PickleApi.phoneCallDetail(accessToken: String, id: String): ApiResult<PhoneCallDetail> =
    send(authorizedGet("v1/phone-calls/$id", accessToken)) { WireJson.decodeFromString<PhoneCallDetail>(it) }

/** 빈 [title] 은 바꾼 이름을 지운다. null 인 값은 그대로 둔다. */
suspend fun PickleApi.editPhoneCall(accessToken: String, id: String, title: String? = null, archived: Boolean? = null): ApiResult<Unit> {
    val body = WireJson.encodeToString(PhonePatch(title, archived)).toRequestBody("application/json".toMediaType())
    return send(authorizedGet("v1/phone-calls/$id", accessToken).newBuilder().patch(body).build()) { }
}

/** 통화 중이면 409. */
suspend fun PickleApi.deletePhoneCall(accessToken: String, id: String): ApiResult<Unit> =
    send(authorizedGet("v1/phone-calls/$id", accessToken).newBuilder().delete().build()) { }

/** 주인 질문에 답한다. 늦은 답도 받는다. 이미 답했으면 409. */
suspend fun PickleApi.answerPhoneQuestion(accessToken: String, id: String, questionId: String, text: String): ApiResult<Unit> =
    send(post("v1/phone-calls/$id/answer", WireJson.encodeToString(PhoneAnswerRequest(questionId, text)), accessToken)) { }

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

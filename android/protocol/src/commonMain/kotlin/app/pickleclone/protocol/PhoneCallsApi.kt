package app.pickleclone.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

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
    /** 실제 전화의 번호(하이픈 포함). */
    val number: String? = null,
    val source: PhoneSource? = null,
    /** 아침에 걸기로 예약한 시각. */
    val scheduledAt: String? = null,
    /** 걸려 온 전화. 다시 걸기·이름 바꾸기·보관이 없다. */
    val inbound: Boolean = false,
    /** 끝난 전화의 결과 한 마디. 없으면 상태 이름을 보인다. */
    val resultLabel: String? = null,
) {
    val name: String get() = title?.takeIf { it.isNotBlank() } ?: label
}

/** 전화에서 주고받은 말. [speaker] 는 `pickle`·`other`. */
@Serializable
data class PhoneLine(val seq: Int, val speaker: String, val text: String)

/** 번호의 출처. [kind] 가 `user` 면 직접 적어 준 번호다. */
@Serializable
data class PhoneSource(val kind: String, val url: String? = null, val title: String? = null)

@Serializable
data class PhoneInfo(val label: String, val value: String)

/** [rows] 는 실제 전화의 용건·조건·결과 줄. [redialBlocked] 는 다시 걸 수 없는 번호의 까닭이다. */
@Serializable
data class PhoneCallDetail(val phoneCall: PhoneCall, val lines: List<PhoneLine> = emptyList(), val rows: List<PhoneInfo> = emptyList(), val redialBlocked: String? = null)

@Serializable
private data class PhoneApproveBody(val version: Int, val cardVersion: Int, val shareNumber: Boolean, val `when`: String, val myNumber: String? = null)

/** 「내 전화번호」. 없으면 [number] 가 null. */
@Serializable
data class MyPhoneNumber(val number: String? = null)

@Serializable
private data class MyPhoneRequest(val number: String)

@Serializable
private data class PhoneCallList(val phoneCalls: List<PhoneCall>)

@Serializable
private data class PhonePatch(val title: String? = null, val archived: Boolean? = null)

@Serializable
private data class PhoneAnswerRequest(val questionId: String, val text: String)

@Serializable
private data class PhoneScriptRequest(val script: String)

suspend fun PickleApi.phoneCalls(accessToken: String): ApiResult<List<PhoneCall>> =
    get("v1/phone-calls", accessToken) { WireJson.decodeFromString<PhoneCallList>(it).phoneCalls }

suspend fun PickleApi.phoneCall(accessToken: String, id: String): ApiResult<PhoneCall> =
    get("v1/phone-calls/$id", accessToken) { WireJson.decodeFromString<PhoneCallDetail>(it).phoneCall }

suspend fun PickleApi.phoneCallDetail(accessToken: String, id: String): ApiResult<PhoneCallDetail> =
    get("v1/phone-calls/$id", accessToken) { WireJson.decodeFromString<PhoneCallDetail>(it) }

/** 빈 [title] 은 바꾼 이름을 지운다. null 인 값은 그대로 둔다. */
suspend fun PickleApi.editPhoneCall(accessToken: String, id: String, title: String? = null, archived: Boolean? = null): ApiResult<Unit> {
    return patch("v1/phone-calls/$id", WireJson.encodeToString(PhonePatch(title, archived)), accessToken) { }
}

/** 통화 중이면 409. */
suspend fun PickleApi.deletePhoneCall(accessToken: String, id: String): ApiResult<Unit> =
    delete("v1/phone-calls/$id", accessToken) { }

/** 걸려 온 전화의 번호·글·말풍선을 지운다. */
suspend fun PickleApi.deletePhoneInbound(accessToken: String, id: String): ApiResult<Unit> =
    delete("v1/phone-inbound/$id", accessToken) { }

/** 주인 질문에 답한다. 늦은 답도 받는다. 이미 답했으면 409. */
suspend fun PickleApi.answerPhoneQuestion(accessToken: String, id: String, questionId: String, text: String): ApiResult<Unit> =
    post("v1/phone-calls/$id/answer", WireJson.encodeToString(PhoneAnswerRequest(questionId, text)), accessToken) { }

/** 거는 중이 아니면 409 `phone_ended`. */
suspend fun PickleApi.pickUpPhoneCall(accessToken: String, id: String): ApiResult<CallJoin> =
    post("v1/phone-calls/$id/pick-up", "{}", accessToken) { WireJson.decodeFromString<CallJoin>(it) }

suspend fun PickleApi.declinePhoneCall(accessToken: String, id: String): ApiResult<Unit> =
    post("v1/phone-calls/$id/decline", "{}", accessToken) { }

/** 끊기. 끝난 전화에 다시 불러도 된다. [notJoined] 는 연결되기 전에 끝난 전화다. */
suspend fun PickleApi.endPhoneCall(accessToken: String, id: String, notJoined: Boolean = false): ApiResult<Unit> =
    post("v1/phone-calls/$id/end", if (notJoined) """{"reason":"not_joined"}""" else "{}", accessToken) { }

/** [script] 는 `accept`·`other_time`·`deposit`·`unknown`·`hangup`. */
suspend fun PickleApi.choosePhoneScript(accessToken: String, id: String, script: String): ApiResult<Unit> =
    post("v1/phone-calls/$id/script", WireJson.encodeToString(PhoneScriptRequest(script)), accessToken) { }

/** 실제 전화 카드의 승인. 밤낮이 바뀌었으면 409 이고 카드가 새로 그려진다. [myNumber] 는 카드에 보인 내 번호다. 저장한 번호가 그새 바뀌었으면 409 `phone_number_changed`. */
suspend fun PickleApi.approvePhoneCall(accessToken: String, actionId: String, version: Int, cardVersion: Int, shareNumber: Boolean, wanted: String, myNumber: String? = null): ApiResult<Unit> =
    post("v1/actions/$actionId/approve", WireJson.encodeToString(PhoneApproveBody(version, cardVersion, shareNumber, wanted, myNumber)), accessToken) { }

/** 같은 상대의 확인 카드를 새로 올린다. 걸지 않는다. */
suspend fun PickleApi.redialPhoneCall(accessToken: String, id: String): ApiResult<Unit> =
    post("v1/phone-calls/$id/redial", "{}", accessToken) { }

/** 실제 전화를 켜지 않은 서버는 404. */
suspend fun PickleApi.myPhoneNumber(accessToken: String): ApiResult<MyPhoneNumber> =
    get("v1/me/phone", accessToken) { WireJson.decodeFromString<MyPhoneNumber>(it) }

/** 010 번호만. 아니면 400. */
suspend fun PickleApi.saveMyPhoneNumber(accessToken: String, number: String): ApiResult<MyPhoneNumber> =
    put("v1/me/phone", WireJson.encodeToString(MyPhoneRequest(number)), accessToken) { WireJson.decodeFromString<MyPhoneNumber>(it) }

suspend fun PickleApi.deleteMyPhoneNumber(accessToken: String): ApiResult<Unit> =
    delete("v1/me/phone", accessToken) { }

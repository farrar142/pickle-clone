package app.pickleclone.protocol

import kotlinx.serialization.json.JsonPrimitive

/** 확인 카드의 승인·닫기(명세 06 §11). `version` 이 다르면 409. [time] 은 권한 브리핑을 받을 시각(`HH:MM`). */
suspend fun PickleApi.answerAction(accessToken: String, actionId: String, approve: Boolean, version: Int, time: String? = null, exclude: List<String> = emptyList(), pick: String? = null): ApiResult<Unit> {
    val dropped = if (exclude.isEmpty()) "" else exclude.joinToString(",", ",\"exclude\":[", "]") { JsonPrimitive(it).toString() }
    val body = "{\"version\":$version" + time?.let { ",\"time\":\"$it\"" }.orEmpty() + dropped + pick?.let { ",\"pick\":${JsonPrimitive(it)}" }.orEmpty() + "}"
    return post("v1/actions/$actionId/${if (approve) "approve" else "dismiss"}", body, accessToken) { }
}

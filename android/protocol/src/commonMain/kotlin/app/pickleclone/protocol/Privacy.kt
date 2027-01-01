package app.pickleclone.protocol

import kotlinx.serialization.Serializable

/** 「데이터와 개인 정보」 화면의 서버 값(명세 21 §16.23). 메일·주소는 운영자 설정이고 없으면 null 이다. */
@Serializable
data class PrivacyInfo(val improve: Boolean, val requestEmail: String? = null, val policyUrl: String? = null, val staffAccess: Boolean = false)

suspend fun PickleApi.privacy(token: String): ApiResult<PrivacyInfo> = get("v1/privacy", token) { WireJson.decodeFromString<PrivacyInfo>(it) }

suspend fun PickleApi.setImprove(token: String, on: Boolean): ApiResult<Unit> = put("v1/privacy/improve", "{\"on\":$on}", token) { }

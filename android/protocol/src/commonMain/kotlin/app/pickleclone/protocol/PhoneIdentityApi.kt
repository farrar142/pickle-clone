package app.pickleclone.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

// 번호 인증(명세 17 §8). 서버의 `packages/protocol/src/phoneIdentity.ts` 와 같은 꼴이다.

/** [number] 는 `01012345678` 꼴이고 인증 전에는 null. [delivery] 가 `log` 면 문자를 보내지 않는 서버다. */
@Serializable
data class VerifiedPhone(val number: String? = null, val discoverable: Boolean = true, val delivery: String = "sms", val countries: List<String> = listOf("82"))

/** 초 단위. */
@Serializable
data class PhoneCode(val codeId: String, val expiresIn: Int, val resendIn: Int)

@Serializable
private data class PhoneCodeRequest(val number: String, val discoverable: Boolean, val country: String? = null)

@Serializable
private data class PhoneVerifyRequest(val codeId: String, val code: String)

@Serializable
private data class PhoneDiscoverableRequest(val discoverable: Boolean)

const val PHONE_CODE_LENGTH = 6

private const val PATH = "v1/me/verified-phone"

/** 번호 인증을 켜지 않은 서버는 404. */
suspend fun PickleApi.verifiedPhone(accessToken: String): ApiResult<VerifiedPhone> =
    get(PATH, accessToken) { WireJson.decodeFromString<VerifiedPhone>(it) }

suspend fun PickleApi.requestPhoneCode(accessToken: String, number: String, discoverable: Boolean, country: String = "82"): ApiResult<PhoneCode> =
    post("$PATH/codes", WireJson.encodeToString(PhoneCodeRequest(number, discoverable, country.takeIf { it != "82" })), accessToken) { WireJson.decodeFromString<PhoneCode>(it) }

suspend fun PickleApi.verifyPhoneCode(accessToken: String, codeId: String, code: String): ApiResult<VerifiedPhone> =
    post("$PATH/verify", WireJson.encodeToString(PhoneVerifyRequest(codeId, code)), accessToken) { WireJson.decodeFromString<VerifiedPhone>(it) }

suspend fun PickleApi.setPhoneDiscoverable(accessToken: String, discoverable: Boolean): ApiResult<VerifiedPhone> =
    patch(PATH, WireJson.encodeToString(PhoneDiscoverableRequest(discoverable)), accessToken) { WireJson.decodeFromString<VerifiedPhone>(it) }

suspend fun PickleApi.deleteVerifiedPhone(accessToken: String): ApiResult<Unit> =
    delete(PATH, accessToken) { }

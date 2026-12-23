package kr.co.sandcorp.pickle.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody

// 타입은 서버의 `packages/protocol/src/calls.ts` 를 따른다(명세 07 §13).

@Serializable
data class CallVoice(val id: String, val label: String)

/** `GET /v1/pickle/voice`. 고를 것이 없으면 [voices] 는 비고 [voice] 는 null. */
@Serializable
data class PickleVoices(val voices: List<CallVoice> = emptyList(), val voice: String? = null)

@Serializable
private data class VoiceRequest(val voice: String)

suspend fun PickleApi.pickleVoices(accessToken: String): ApiResult<PickleVoices> =
    send(authorizedGet("v1/pickle/voice", accessToken)) { WireJson.decodeFromString<PickleVoices>(it) }

suspend fun PickleApi.setPickleVoice(accessToken: String, voice: String): ApiResult<Unit> {
    val body = WireJson.encodeToString(VoiceRequest(voice)).toRequestBody("application/json".toMediaType())
    return send(authorizedGet("v1/pickle/voice", accessToken).newBuilder().put(body).build()) { }
}

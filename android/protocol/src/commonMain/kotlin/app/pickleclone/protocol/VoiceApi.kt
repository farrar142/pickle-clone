package app.pickleclone.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

// 타입은 서버의 `packages/protocol/src/calls.ts` 를 따른다(명세 07 §13).

@Serializable
data class CallVoice(val id: String, val label: String)

/** `GET /v1/pickle/voice`. 고를 것이 없으면 [voices] 는 비고 [voice] 는 null. [reset] 은 고른 목소리가 없어져 기본으로 되돌렸다. */
@Serializable
data class PickleVoices(val voices: List<CallVoice> = emptyList(), val voice: String? = null, val reset: Boolean = false)

@Serializable
private data class VoiceRequest(val voice: String)

suspend fun PickleApi.pickleVoices(accessToken: String): ApiResult<PickleVoices> =
    get("v1/pickle/voice", accessToken) { WireJson.decodeFromString<PickleVoices>(it) }

suspend fun PickleApi.setPickleVoice(accessToken: String, voice: String): ApiResult<Unit> {
    return put("v1/pickle/voice", WireJson.encodeToString(VoiceRequest(voice)), accessToken) { }
}

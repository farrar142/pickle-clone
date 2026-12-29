package app.pickleclone.protocol

import io.ktor.client.plugins.timeout
import io.ktor.client.request.setBody
import io.ktor.client.request.url
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import io.ktor.http.content.ByteArrayContent
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

// 타입은 서버의 `packages/protocol/src/dictation.ts` 를 따른다(명세 15 §5).

/** `POST /v1/dictation/session`. [mode] 는 `server`·`device`. */
@Serializable
data class DictationSession(val mode: String = "device", val maxSeconds: Int = 60, val loading: Boolean = false)

@Serializable
private data class DictationLanguage(val lang: String)

@Serializable
private data class DictationText(val text: String = "")

/** 게이트웨이가 모델을 올리는 30초와 받아 적는 30초. */
private const val TRANSCRIBE_TIMEOUT_MILLIS = 75_000L

suspend fun PickleApi.dictationSession(accessToken: String, lang: String): ApiResult<DictationSession> =
    post("v1/dictation/session", WireJson.encodeToString(DictationLanguage(lang)), accessToken) { WireJson.decodeFromString<DictationSession>(it) }

suspend fun PickleApi.transcribe(accessToken: String, lang: String, pcm: ByteArray): ApiResult<String> = http.apiRequest({
    method = HttpMethod.Post
    url(endpoint("v1/dictation", query = mapOf("lang" to lang)))
    bearer(accessToken)
    setBody(ByteArrayContent(pcm, ContentType.Application.OctetStream))
    timeout { socketTimeoutMillis = TRANSCRIBE_TIMEOUT_MILLIS }
}) { response -> response.toResult { WireJson.decodeFromString<DictationText>(it).text } }

class ApiDictationServer(private val api: PickleApi, private val sessions: SessionManager) : DictationServer {
    override suspend fun session(lang: String) = sessions.authorized { api.dictationSession(it, lang) }

    override suspend fun transcribe(lang: String, pcm: ByteArray) = sessions.authorized { api.transcribe(it, lang, pcm) }
}

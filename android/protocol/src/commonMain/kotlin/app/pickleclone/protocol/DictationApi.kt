package app.pickleclone.protocol

import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.timeout
import io.ktor.client.plugins.websocket.WebSockets
import io.ktor.client.plugins.websocket.webSocket
import io.ktor.client.request.setBody
import io.ktor.client.request.url
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import io.ktor.http.URLBuilder
import io.ktor.http.URLProtocol
import io.ktor.http.content.ByteArrayContent
import io.ktor.websocket.Frame
import io.ktor.websocket.readText
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

// 타입은 서버의 `packages/protocol/src/dictation.ts` 를 따른다(명세 15 §5).

/** `POST /v1/dictation/session`. [mode] 는 `server`·`device`, [stream] 이면 이어 올린다. */
@Serializable
data class DictationSession(val mode: String = "device", val maxSeconds: Int = 60, val loading: Boolean = false, val stream: Boolean = false)

@Serializable
private data class DictationLanguage(val lang: String)

@Serializable
private data class DictationText(val text: String = "")

/** 게이트웨이가 모델을 올리는 30초와 받아 적는 60초. */
private const val TRANSCRIBE_TIMEOUT_MILLIS = 100_000L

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

    override fun live(lang: String, onPartial: (String) -> Unit): DictationLive = SocketDictation(api, sessions, lang, onPartial)
}

@Serializable
private data class LiveFrame(val type: String, val text: String = "")

private val liveScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

/** `WS /v1/dictation/stream`. 올릴 PCM 을 쌓았다가 열리는 대로 보낸다. */
private class SocketDictation(api: PickleApi, sessions: SessionManager, lang: String, onPartial: (String) -> Unit) : DictationLive {
    private val queued = Channel<Frame>(Channel.UNLIMITED)
    private val final = CompletableDeferred<String?>()
    private val job = liveScope.launch {
        val token = (sessions.authorized { ApiResult.Ok(it) } as? ApiResult.Ok)?.value ?: return@launch
        val client = platformHttpClient {
            install(WebSockets)
            install(HttpTimeout) { connectTimeoutMillis = HttpDefaults.CONNECT_TIMEOUT_MILLIS }
            install(commonHeaders(::deviceZone))
        }
        try {
            val address = URLBuilder(api.endpoint("v1/dictation/stream", query = mapOf("lang" to lang))).apply {
                protocol = if (protocol == URLProtocol.HTTPS) URLProtocol.WSS else URLProtocol.WS
            }.build()
            client.webSocket({
                url(address)
                bearer(token)
            }) {
                val writer = launch { for (frame in queued) send(frame) }
                for (frame in incoming) {
                    if (frame !is Frame.Text) continue
                    val said = WireJson.decodeFromString<LiveFrame>(frame.readText())
                    when (said.type) {
                        "partial" -> onPartial(said.text)
                        "final" -> final.complete(said.text)
                        "error" -> break
                    }
                    if (final.isCompleted) break
                }
                writer.cancel()
            }
        } catch (e: Exception) {
            currentCoroutineContext().ensureActive()
        } finally {
            client.close()
        }
    }.also { it.invokeOnCompletion { final.complete(null) } }

    override fun send(pcm: ByteArray) {
        queued.trySend(Frame.Binary(true, pcm))
    }

    override suspend fun finish(): String? {
        queued.trySend(Frame.Text("{\"type\":\"end\"}"))
        return withTimeoutOrNull(TRANSCRIBE_TIMEOUT_MILLIS) { final.await() }
    }

    override fun close() {
        queued.close()
        job.cancel()
    }
}

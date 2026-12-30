package app.pickleclone.protocol

import app.pickleclone.ui.uiLanguage
import io.ktor.client.HttpClient
import io.ktor.client.HttpClientConfig
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.api.createClientPlugin
import io.ktor.client.request.HttpRequestBuilder
import io.ktor.client.request.header
import io.ktor.client.request.prepareRequest
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.content.TextContent
import io.ktor.http.isSuccess
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.withContext
import kotlinx.datetime.TimeZone
import kotlinx.io.IOException
import kotlinx.serialization.SerializationException

/** 전송 시간 값. 읽기·쓰기 제한은 전체 시간이 아니라 아무것도 오가지 않는 시간이다. */
object HttpDefaults {
    const val CONNECT_TIMEOUT_MILLIS = 10_000L
    const val SOCKET_TIMEOUT_MILLIS = 10_000L

    /** WebSocket ping(NPMplus 읽기 제한 60초 안). */
    const val PING_INTERVAL_MILLIS = 20_000L
}

/** 동시 요청 수. OkHttp 의 기본은 한 서버에 5개라 서버가 붙드는 요청이 있으면 뒤가 밀린다. */
internal const val MAX_REQUESTS = 64

internal fun deviceZone(): String = TimeZone.currentSystemDefault().id

/**
 * 서버로 가는 모든 요청에 기기의 시간대(`X-Time-Zone`, IANA 이름, 명세 06 §11), 화면 언어(`Accept-Language`, 명세 16 §10), `User-Agent` 를 싣는다.
 * 시간대는 요청마다 다시 읽는다. `User-Agent` 를 비우면 Ktor 가 `ktor-client` 를 넣는다.
 */
internal fun commonHeaders(zone: () -> String) = createClientPlugin("CommonHeaders") {
    onRequest { request, _ ->
        request.headers["X-Time-Zone"] = zone()
        request.headers[HttpHeaders.AcceptLanguage] = uiLanguage
        if (HttpHeaders.UserAgent !in request.headers) request.headers[HttpHeaders.UserAgent] = defaultUserAgent
    }
}

/** 요청의 `User-Agent`. */
internal expect val defaultUserAgent: String

/** 플랫폼 엔진의 클라이언트. 캐시하지 않고 리다이렉트를 따르며 한 서버에 [MAX_REQUESTS]개까지 동시에 보낸다. */
internal expect fun platformHttpClient(config: HttpClientConfig<*>.() -> Unit): HttpClient

/** REST 호출의 클라이언트. */
fun pickleHttpClient(
    socketTimeoutMillis: Long = HttpDefaults.SOCKET_TIMEOUT_MILLIS,
    zone: () -> String = ::deviceZone,
): HttpClient = platformHttpClient {
    expectSuccess = false
    install(HttpTimeout) {
        connectTimeoutMillis = HttpDefaults.CONNECT_TIMEOUT_MILLIS
        this.socketTimeoutMillis = socketTimeoutMillis
    }
    install(commonHeaders(zone))
}

private val JSON_UTF8 = ContentType.parse("application/json; charset=utf-8")

fun HttpRequestBuilder.bearer(token: String) = header(HttpHeaders.Authorization, "Bearer $token")

fun HttpRequestBuilder.jsonBody(json: String) = setBody(TextContent(json, JSON_UTF8))

/**
 * 요청 하나를 [ApiResult] 로 바꾼다. 네트워크 오류와 읽지 못하는 답은 [ApiResult.NetworkError] 이고,
 * 취소는 그대로 올린다. 본문은 [read] 가 읽는 만큼만 받는다.
 */
suspend fun <T> HttpClient.apiRequest(
    request: HttpRequestBuilder.() -> Unit,
    read: suspend (HttpResponse) -> ApiResult<T>,
): ApiResult<T> = withContext(Dispatchers.IO) {
    try {
        prepareRequest { request() }.execute { read(it) }
    } catch (e: IOException) {
        ApiResult.NetworkError(e)
    } catch (e: SerializationException) {
        ApiResult.NetworkError(e)
    }
}

/** 2xx 면 본문을 [parse] 하고, 아니면 서버의 오류 본문을 읽는다. */
suspend fun <T> HttpResponse.toResult(parse: (String) -> T): ApiResult<T> {
    val body = bodyAsText()
    return if (status.isSuccess()) {
        ApiResult.Ok(parse(body))
    } else {
        ApiResult.Failure(status.value, runCatching { WireJson.decodeFromString<ErrorEnvelope>(body).error }.getOrNull())
    }
}

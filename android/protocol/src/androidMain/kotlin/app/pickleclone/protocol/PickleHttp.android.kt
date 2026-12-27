package app.pickleclone.protocol

import io.ktor.client.HttpClient
import io.ktor.client.HttpClientConfig
import io.ktor.client.engine.okhttp.OkHttp
import okhttp3.Dispatcher

internal actual val defaultUserAgent: String = "okhttp/${okhttp3.OkHttp.VERSION}"

internal actual fun platformHttpClient(config: HttpClientConfig<*>.() -> Unit): HttpClient = HttpClient(OkHttp) {
    config()
    // 리다이렉트는 엔진이 따른다.
    followRedirects = false
    engine {
        config {
            followRedirects(true)
            followSslRedirects(true)
            // OkHttp 의 기본은 한 서버에 5개라 서버가 붙드는 요청이 있으면 뒤가 밀린다.
            dispatcher(
                Dispatcher().apply {
                    maxRequests = MAX_REQUESTS
                    maxRequestsPerHost = MAX_REQUESTS
                },
            )
        }
    }
}

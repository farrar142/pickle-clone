package app.pickleclone.protocol

import io.ktor.client.HttpClient
import io.ktor.client.HttpClientConfig
import io.ktor.client.engine.darwin.Darwin
import platform.Foundation.NSURLRequestReloadIgnoringLocalCacheData

internal actual val defaultUserAgent: String = "pickle-ios"

internal actual fun platformHttpClient(config: HttpClientConfig<*>.() -> Unit): HttpClient = HttpClient(Darwin) {
    config()
    // Darwin 엔진은 리다이렉트를 따르지 않는다. Ktor 의 것은 301–303 의 POST 를 그대로 다시 보내 쓰지 않는다.
    followRedirects = false
    install(Redirect)
    engine {
        configureSession {
            setURLCache(null)
            setRequestCachePolicy(NSURLRequestReloadIgnoringLocalCacheData)
            setHTTPCookieStorage(null)
            setHTTPShouldSetCookies(false)
            setHTTPMaximumConnectionsPerHost(MAX_REQUESTS.toLong())
        }
    }
}

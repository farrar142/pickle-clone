package app.pickleclone.protocol

import io.ktor.client.HttpClient
import io.ktor.client.HttpClientConfig
import io.ktor.client.engine.darwin.Darwin
import io.ktor.client.plugins.HttpRedirect
import platform.Foundation.NSURLRequestReloadIgnoringLocalCacheData

internal actual val defaultUserAgent: String = "pickle-ios"

internal actual fun platformHttpClient(config: HttpClientConfig<*>.() -> Unit): HttpClient = HttpClient(Darwin) {
    config()
    // Darwin 엔진은 리다이렉트를 따르지 않아 Ktor 가 따른다. 307 의 POST 도 따라간다.
    install(HttpRedirect) { checkHttpMethod = false }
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

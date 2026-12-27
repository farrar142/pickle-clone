package app.pickleclone.protocol

import io.ktor.client.plugins.api.Send
import io.ktor.client.plugins.api.createClientPlugin
import io.ktor.client.request.HttpRequestBuilder
import io.ktor.client.request.takeFrom
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.content.OutgoingContent
import io.ktor.http.isSecure
import io.ktor.http.takeFrom
import io.ktor.utils.io.InternalAPI

private const val MAX_REDIRECTS = 20

private object NoBody : OutgoingContent.NoContent()

/**
 * OkHttp 와 같게 따른다: 301·302·303 은 본문 없는 GET(HEAD 는 그대로), 307·308 은 메서드와 본문 그대로.
 * 서버(scheme·host·port)가 바뀌면 `Authorization` 을 뺀다. https 에서 http 로는 따르지 않는다.
 */
@OptIn(InternalAPI::class)
internal val Redirect = createClientPlugin("PickleRedirect") {
    on(Send) { first ->
        var request = first
        var call = proceed(request)
        repeat(MAX_REDIRECTS) {
            val status = call.response.status.value
            if (status !in listOf(301, 302, 303, 307, 308)) return@on call
            val location = call.response.headers[HttpHeaders.Location] ?: return@on call
            val from = request.url.build()
            val next = HttpRequestBuilder().takeFromWithExecutionContext(request)
            next.url.parameters.clear()
            next.url.takeFrom(location)
            val to = next.url.build()
            if (from.protocol.isSecure() && !to.protocol.isSecure()) return@on call
            if (from.protocol != to.protocol || from.host != to.host || from.port != to.port) next.headers.remove(HttpHeaders.Authorization)
            if (status <= 303 && next.method != HttpMethod.Get && next.method != HttpMethod.Head) {
                next.method = HttpMethod.Get
                next.body = NoBody
                next.headers.remove(HttpHeaders.ContentType)
                next.headers.remove(HttpHeaders.ContentLength)
            }
            request = next
            call = proceed(request)
        }
        call
    }
}

package app.pickleclone.protocol

import io.ktor.http.ContentType
import io.ktor.http.Headers
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.install
import io.ktor.server.cio.CIO
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.httpMethod
import io.ktor.server.request.receiveText
import io.ktor.server.request.uri
import io.ktor.server.response.respond
import io.ktor.server.response.respondText
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
import io.ktor.server.websocket.WebSocketUpgrade
import io.ktor.server.websocket.WebSockets
import io.ktor.websocket.WebSocketSession
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout

/** 서버가 받은 요청 하나. */
class Seen(val method: String, val uri: String, val body: String, private val headers: Headers) {
    fun header(name: String): String? = headers[name]
}

/** 전송 계약 테스트의 상대편. 모든 요청이 [handle] 로 온다. */
class ContractServer : AutoCloseable {
    var handle: suspend (ApplicationCall, Seen) -> Unit = { call, _ -> call.respond(HttpStatusCode.NotFound) }
    val seen = Channel<Seen>(Channel.UNLIMITED)

    private val server = embeddedServer(CIO, host = "127.0.0.1", port = 0) {
        // 핸들러가 읽지 않으면 소켓에서도 읽지 않는다(기본은 무제한으로 받아 둔다).
        install(WebSockets) { channels { incoming = bounded(1) } }
        routing {
            route("{...}") {
                handle {
                    val method = call.request.httpMethod
                    // 업그레이드(GET)는 본문을 읽지 않는다. 헤더는 답한 뒤에도 보려고 복사한다.
                    val body = if (method == HttpMethod.Get) "" else call.receiveText()
                    val request = Seen(method.value, call.request.uri, body, Headers.build { appendAll(call.request.headers) })
                    seen.send(request)
                    this@ContractServer.handle(call, request)
                }
            }
        }
    }.apply { start(wait = false) }

    val url: String = "http://127.0.0.1:${runBlocking { server.engine.resolvedConnectors().first().port }}/"

    suspend fun next(): Seen = withTimeout(5_000) { seen.receive() }

    override fun close() = server.stop(0, 0)
}

suspend fun ApplicationCall.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
    respondText(body, ContentType.Application.Json, status)

/** 제어 프레임(ping·close)까지 그대로 보이는 서버 쪽 WebSocket. 자동 응답이 없다. */
suspend fun ApplicationCall.rawWebSocket(session: suspend WebSocketSession.() -> Unit) =
    respond(WebSocketUpgrade(this, handle = session))

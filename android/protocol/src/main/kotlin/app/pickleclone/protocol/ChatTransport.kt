package app.pickleclone.protocol

import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.api.createClientPlugin
import io.ktor.client.plugins.websocket.WebSockets
import io.ktor.client.plugins.websocket.webSocket
import io.ktor.client.request.url
import io.ktor.http.HttpStatusCode
import io.ktor.http.URLBuilder
import io.ktor.http.URLProtocol
import io.ktor.http.Url
import io.ktor.http.appendPathSegments
import io.ktor.websocket.CloseReason
import io.ktor.websocket.Frame
import io.ktor.websocket.readText
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import okhttp3.Dispatcher
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit

/** WebSocket 한 줄. 엔진은 OkHttp 를 모르고 이것만 본다(시험에서는 가짜로 바꾼다). */
interface ChatTransport {
    fun connect(after: Long?, accessToken: String, listener: Listener): Connection

    interface Listener {
        fun onText(text: String)

        /** 서버가 닫았거나(코드 4401 = 액세스 토큰 만료) 우리가 닫았다. */
        fun onClosed(code: Int, reason: String)

        fun onFailure(cause: Throwable)
    }

    interface Connection {
        /** 보냈으면 true. 연결이 이미 죽었으면 false. */
        fun send(text: String): Boolean

        fun close(code: Int = 1000, reason: String = "")

        /** 곧바로 버린다. 아직 안 나간 글은 보내지 않는다. */
        fun cancel() = close()
    }
}

/** 서버가 액세스 토큰 만료로 연결을 닫을 때 쓰는 코드. */
const val CLOSE_TOKEN_EXPIRED = 4401

/** 닫는 번호를 못 받았을 때(RFC 6455 의 1006). */
private const val CLOSE_ABNORMAL = 1006

/**
 * `GET /v1/ws?after=` 에 Ktor(OkHttp 엔진)로 붙는다.
 * Ktor 의 세션은 버릴 때도 닫는 인사를 보내며 쌓인 말을 먼저 내보낸다. [ChatTransport.Connection.cancel] 은 바로 버려야 해서
 * OkHttp 의 소켓을 받아 둔다.
 *
 * 업그레이드는 Ktor 의 client 가 아니라 모든 연결이 나눠 쓰는 [okHttp] 로 나간다. 그래서 WebSocket 의
 * 시간 제한과 ping 은 [okHttp] 에만 건다(Ktor 의 `HttpTimeout` 값은 쓰이지 않는다).
 */
class WebSocketChatTransport(
    baseUrl: String,
    pingMillis: Long = HttpDefaults.PING_INTERVAL_MILLIS,
    socketTimeoutMillis: Long = HttpDefaults.SOCKET_TIMEOUT_MILLIS,
    private val zone: () -> String = ::deviceZone,
) : ChatTransport {
    private val baseUrl = Url(baseUrl)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** TLS 세션을 이어 쓰도록 하나만 둔다. */
    private val okHttp = OkHttpClient.Builder()
        .connectTimeout(HttpDefaults.CONNECT_TIMEOUT_MILLIS, TimeUnit.MILLISECONDS)
        .readTimeout(socketTimeoutMillis, TimeUnit.MILLISECONDS)
        .writeTimeout(socketTimeoutMillis, TimeUnit.MILLISECONDS)
        .pingInterval(pingMillis, TimeUnit.MILLISECONDS)
        .build()

    override fun connect(after: Long?, accessToken: String, listener: ChatTransport.Listener): ChatTransport.Connection {
        val socket = Socket(okHttp)
        val outgoing = Channel<Frame>(Channel.UNLIMITED)
        val job = scope.launch { run(socket, after, accessToken, outgoing, listener) }
        job.invokeOnCompletion { outgoing.close() }
        return object : ChatTransport.Connection {
            override fun send(text: String) = outgoing.trySend(Frame.Text(text)).isSuccess

            override fun close(code: Int, reason: String) {
                outgoing.trySend(Frame.Close(CloseReason(code.toShort(), reason)))
                outgoing.close()
            }

            override fun cancel() {
                // 소켓을 먼저 끊는다. 채널을 먼저 닫으면 남은 글이 그 사이에 나갈 수 있다.
                socket.cancel()
                outgoing.close()
                job.cancel()
            }
        }
    }

    private suspend fun run(socket: Socket, after: Long?, accessToken: String, outgoing: Channel<Frame>, listener: ChatTransport.Listener) {
        var unauthorized = false
        val client = HttpClient(OkHttp) {
            install(WebSockets)
            // OkHttp 엔진은 이 플러그인이 있어야 요청을 보낸다.
            install(HttpTimeout)
            install(commonHeaders(zone))
            install(createClientPlugin("Unauthorized") { onResponse { if (it.status == HttpStatusCode.Unauthorized) unauthorized = true } })
            engine {
                preconfigured = okHttp
                // 엔진을 닫으면 그 엔진 client 의 dispatcher 도 닫힌다. 나눠 쓰는 것이 닫히지 않게 따로 준다.
                config { dispatcher(Dispatcher()) }
                webSocketFactory = socket
            }
        }
        try {
            client.webSocket({
                url(
                    URLBuilder(baseUrl).apply {
                        protocol = if (protocol == URLProtocol.HTTPS) URLProtocol.WSS else URLProtocol.WS
                        appendPathSegments("v1", "ws")
                        after?.let { parameters.append("after", it.toString()) }
                    }.build(),
                )
                bearer(accessToken)
            }) {
                val writer = launch { for (frame in outgoing) send(frame) }
                for (frame in incoming) if (frame is Frame.Text) listener.onText(frame.readText())
                writer.cancel()
                val closed = closeReason.await()
                outgoing.close()
                listener.onClosed(closed?.code?.toInt() ?: CLOSE_ABNORMAL, closed?.message.orEmpty())
            }
        } catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            outgoing.close()
            // 업그레이드 응답이 401 이면 토큰 만료와 같게 다룬다.
            if (unauthorized) listener.onClosed(CLOSE_TOKEN_EXPIRED, "unauthorized") else listener.onFailure(e)
        } finally {
            client.close()
        }
    }

    /** 연결 하나의 OkHttp 소켓. */
    private class Socket(private val okHttp: OkHttpClient) : WebSocket.Factory {
        private var socket: WebSocket? = null
        private var cancelled = false

        @Synchronized
        override fun newWebSocket(request: Request, listener: WebSocketListener): WebSocket =
            okHttp.newWebSocket(request, listener).also {
                socket = it
                if (cancelled) it.cancel()
            }

        @Synchronized
        fun cancel() {
            cancelled = true
            socket?.cancel()
        }
    }
}

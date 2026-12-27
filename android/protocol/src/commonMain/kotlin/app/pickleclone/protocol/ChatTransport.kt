package app.pickleclone.protocol

import io.ktor.http.URLBuilder
import io.ktor.http.URLProtocol
import io.ktor.http.Url
import io.ktor.http.appendPathSegments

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

        /** 곧바로 버린다. 아직 안 나간 글은 보내지 않고, 버린 탓에 생기는 콜백도 없다. */
        fun cancel() = close()
    }
}

/** 서버가 액세스 토큰 만료로 연결을 닫을 때 쓰는 코드. */
const val CLOSE_TOKEN_EXPIRED = 4401

/** 닫는 번호를 못 받았을 때(RFC 6455 의 1006). */
internal const val CLOSE_ABNORMAL = 1006

/** `GET /v1/ws?after=` 에 붙는다. [ChatTransport.Connection.cancel] 은 닫는 인사 없이 소켓을 바로 버린다. */
expect class WebSocketChatTransport(
    baseUrl: String,
    pingMillis: Long = HttpDefaults.PING_INTERVAL_MILLIS,
    socketTimeoutMillis: Long = HttpDefaults.SOCKET_TIMEOUT_MILLIS,
    zone: () -> String = ::deviceZone,
) : ChatTransport {
    override fun connect(after: Long?, accessToken: String, listener: ChatTransport.Listener): ChatTransport.Connection
}

internal fun webSocketUrl(baseUrl: Url, after: Long?): Url = URLBuilder(baseUrl).apply {
    protocol = if (protocol == URLProtocol.HTTPS) URLProtocol.WSS else URLProtocol.WS
    appendPathSegments("v1", "ws")
    after?.let { parameters.append("after", it.toString()) }
}.build()

package app.pickleclone.protocol

import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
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

/** `GET /v1/ws?after=` 에 붙는다. */
class WebSocketChatTransport(
    baseUrl: String,
    client: OkHttpClient = pickleHttpClient(),
    pingMillis: Long = HttpDefaults.PING_INTERVAL_MILLIS,
) : ChatTransport {
    private val baseUrl = baseUrl.toHttpUrl()
    private val http = client.newBuilder().pingInterval(pingMillis, TimeUnit.MILLISECONDS).build()
    override fun connect(after: Long?, accessToken: String, listener: ChatTransport.Listener): ChatTransport.Connection {
        val url = baseUrl.newBuilder().addPathSegments("v1/ws").apply { after?.let { addQueryParameter("after", it.toString()) } }.build()
        val request = Request.Builder().url(url).header("Authorization", "Bearer $accessToken").build()
        val socket = http.newWebSocket(
            request,
            object : WebSocketListener() {
                override fun onMessage(webSocket: WebSocket, text: String) = listener.onText(text)

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(code, reason)
                    listener.onClosed(code, reason)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = listener.onClosed(code, reason)

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    // 업그레이드 응답이 401 이면 토큰 만료와 같게 다룬다.
                    if (response?.code == 401) listener.onClosed(CLOSE_TOKEN_EXPIRED, "unauthorized") else listener.onFailure(t)
                }
            },
        )
        return object : ChatTransport.Connection {
            override fun send(text: String) = socket.send(text)

            override fun close(code: Int, reason: String) {
                socket.close(code, reason)
            }

            override fun cancel() = socket.cancel()
        }
    }
}

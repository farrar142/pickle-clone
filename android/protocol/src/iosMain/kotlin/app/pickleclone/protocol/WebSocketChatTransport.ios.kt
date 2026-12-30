package app.pickleclone.protocol

import app.pickleclone.ui.uiLanguage
import io.ktor.http.HttpHeaders
import io.ktor.http.Url
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import platform.Foundation.NSData
import platform.Foundation.NSError
import platform.Foundation.NSHTTPURLResponse
import platform.Foundation.NSMutableURLRequest
import platform.Foundation.NSURL
import platform.Foundation.NSURLSession
import platform.Foundation.NSURLSessionConfiguration
import platform.Foundation.NSURLSessionWebSocketDelegateProtocol
import platform.Foundation.NSURLSessionWebSocketMessage
import platform.Foundation.NSURLSessionWebSocketTask
import platform.Foundation.create
import platform.Foundation.setValue
import platform.darwin.NSObject
import platform.posix.memcpy

/** 받는 메시지 하나의 상한. `NSURLSessionWebSocketTask` 의 기본은 1 MiB 다. */
private const val MAX_MESSAGE_BYTES = 16L * 1024 * 1024

/** 조용한 연결을 `NSURLSession` 이 끊지 않게 하는 값. 업그레이드 제한은 직접 잰다. */
private const val NO_TIMEOUT_SECONDS = 7.0 * 24 * 60 * 60

/**
 * `NSURLSessionWebSocketTask` 로 붙는다. Ktor Darwin 엔진은 401 업그레이드를 알리지 않고
 * 닫는 인사 없이 버리는 길이 없어 직접 쓴다.
 */
actual class WebSocketChatTransport actual constructor(
    baseUrl: String,
    private val pingMillis: Long,
    private val socketTimeoutMillis: Long,
    private val zone: () -> String,
) : ChatTransport {
    private val baseUrl = Url(baseUrl)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    actual override fun connect(after: Long?, accessToken: String, listener: ChatTransport.Listener): ChatTransport.Connection {
        val request = NSMutableURLRequest(uRL = NSURL(string = webSocketUrl(baseUrl, after).toString()))
        request.setTimeoutInterval(NO_TIMEOUT_SECONDS)
        request.setValue("Bearer $accessToken", forHTTPHeaderField = HttpHeaders.Authorization)
        request.setValue(zone(), forHTTPHeaderField = "X-Time-Zone")
        request.setValue(uiLanguage, forHTTPHeaderField = HttpHeaders.AcceptLanguage)
        request.setValue(defaultUserAgent, forHTTPHeaderField = HttpHeaders.UserAgent)

        val delegate = Delegate()
        val configuration = NSURLSessionConfiguration.ephemeralSessionConfiguration
        configuration.setTimeoutIntervalForRequest(NO_TIMEOUT_SECONDS)
        val session = NSURLSession.sessionWithConfiguration(configuration, delegate, delegateQueue = null)
        val task = session.webSocketTaskWithRequest(request)
        task.setMaximumMessageSize(MAX_MESSAGE_BYTES)

        val outgoing = Channel<Outgoing>(Channel.UNLIMITED)
        val job = scope.launch {
            try {
                run(task, delegate, outgoing, listener)
            } catch (e: Exception) {
                currentCoroutineContext().ensureActive()
                outgoing.close()
                listener.onFailure(e)
            }
        }
        // 시작하기 전에 cancel 하면 본문이 돌지 않아 여기서 정리한다. 세션은 invalidate 전까지 delegate 를 붙잡는다.
        job.invokeOnCompletion {
            outgoing.close()
            session.invalidateAndCancel()
        }
        return object : ChatTransport.Connection {
            override fun send(text: String) = outgoing.trySend(Outgoing.Text(text)).isSuccess

            override fun close(code: Int, reason: String) {
                outgoing.trySend(Outgoing.Close(code, reason))
                outgoing.close()
            }

            override fun cancel() {
                // 콜백을 먼저 막고 소켓을 버린다. 남은 글은 보내지 않는다.
                job.cancel()
                task.cancel()
                outgoing.close()
            }
        }
    }

    private suspend fun run(
        task: NSURLSessionWebSocketTask,
        delegate: Delegate,
        outgoing: Channel<Outgoing>,
        listener: ChatTransport.Listener,
    ) = coroutineScope {
        var closing: Outgoing.Close? = null
        task.resume()
        val watchdog = launch {
            if (withTimeoutOrNull(socketTimeoutMillis) { delegate.opened.await() } == null) task.cancel()
        }
        val writer = launch {
            delegate.opened.await()
            for (message in outgoing) {
                when (message) {
                    is Outgoing.Text -> task.sendText(message.text)
                    is Outgoing.Close -> {
                        closing = message
                        task.cancelWithCloseCode(message.code.toLong(), message.reason.encodeToByteArray().toData())
                    }
                }
            }
        }
        val pinger = launch {
            delegate.opened.await()
            var answered = CompletableDeferred(Unit)
            // 다음 ping 때까지 답이 없으면 끊긴 것으로 본다.
            while (true) {
                delay(pingMillis)
                if (!answered.isCompleted) break
                val pong = CompletableDeferred<Unit>()
                answered = pong
                task.sendPingWithPongReceiveHandler { error -> if (error == null) pong.complete(Unit) }
            }
            task.cancel()
        }

        while (true) {
            val received = task.receive() ?: break
            received.text?.let(listener::onText)
        }
        watchdog.cancel()
        writer.cancel()
        pinger.cancel()
        outgoing.close()

        // 받기가 끝난 까닭: 서버나 우리가 닫았으면 그 번호, 아니면 실패.
        val code = task.closeCode.toInt()
        val status = (task.response as? NSHTTPURLResponse)?.statusCode?.toInt()
        val ours = closing
        when {
            status == 401 -> listener.onClosed(CLOSE_TOKEN_EXPIRED, "unauthorized")
            code != 0 && code != CLOSE_ABNORMAL -> listener.onClosed(code, task.closeReason?.toText().orEmpty())
            ours != null -> listener.onClosed(ours.code, ours.reason)
            else -> listener.onFailure(Exception(task.error?.localizedDescription ?: "websocket closed"))
        }
    }

    private sealed interface Outgoing {
        data class Text(val text: String) : Outgoing
        data class Close(val code: Int, val reason: String) : Outgoing
    }

    private class Delegate : NSObject(), NSURLSessionWebSocketDelegateProtocol {
        val opened = CompletableDeferred<Unit>()

        override fun URLSession(session: NSURLSession, webSocketTask: NSURLSessionWebSocketTask, didOpenWithProtocol: String?) {
            opened.complete(Unit)
        }
    }

    /** 받은 메시지 하나. 글이 아니면 [text] 가 null 이다. */
    private class Received(val text: String?)

    /** 연결이 끝났으면 null. */
    private suspend fun NSURLSessionWebSocketTask.receive(): Received? {
        val result = CompletableDeferred<Received?>()
        receiveMessageWithCompletionHandler { message: NSURLSessionWebSocketMessage?, error: NSError? ->
            result.complete(if (message == null || error != null) null else Received(message.string))
        }
        return result.await()
    }

    /** 한 번에 하나씩 보내 버릴 때 남은 글이 나가지 않게 한다. */
    private suspend fun NSURLSessionWebSocketTask.sendText(text: String) {
        val sent = CompletableDeferred<Unit>()
        sendMessage(NSURLSessionWebSocketMessage(string = text)) { sent.complete(Unit) }
        sent.await()
    }

    private fun ByteArray.toData(): NSData? =
        if (isEmpty()) null else usePinned { NSData.create(bytes = it.addressOf(0), length = size.toULong()) }

    private fun NSData.toText(): String {
        val data = this
        if (data.length == 0uL) return ""
        val bytes = ByteArray(data.length.toInt())
        bytes.usePinned { memcpy(it.addressOf(0), data.bytes, data.length) }
        return bytes.decodeToString()
    }
}

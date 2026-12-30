package app.pickleclone.protocol

import io.ktor.http.HttpHeaders
import app.pickleclone.ui.uiLanguage
import io.ktor.http.Url
import kotlin.coroutines.resume
import kotlinx.cinterop.BetaInteropApi
import kotlinx.cinterop.readBytes
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.io.IOException
import platform.Foundation.*
import platform.darwin.NSObject

private class UploadProgress(private val onProgress: (Long) -> Unit) : NSObject(), NSURLSessionTaskDelegateProtocol {
    override fun URLSession(session: NSURLSession, task: NSURLSessionTask, didSendBodyData: Long, totalBytesSent: Long, totalBytesExpectedToSend: Long) {
        onProgress(totalBytesSent)
    }
}

// Ktor 의 Darwin 엔진은 본문을 메모리에 모아 보내므로 NSURLSession 의 파일 올리기를 쓴다.
@OptIn(BetaInteropApi::class)
internal actual suspend fun PickleApi.sendFile(url: Url, token: String, mime: String, path: String, size: Long, onProgress: (Long) -> Unit): ApiResult<Artifact> =
    suspendCancellableCoroutine { cont ->
        val request = NSMutableURLRequest(uRL = NSURL(string = url.toString()))
        request.setHTTPMethod("POST")
        request.setTimeoutInterval(FILE_TIMEOUT_MILLIS / 1000.0)
        request.setValue("Bearer $token", forHTTPHeaderField = "Authorization")
        request.setValue(mime, forHTTPHeaderField = "Content-Type")
        request.setValue(defaultUserAgent, forHTTPHeaderField = "User-Agent")
        request.setValue(deviceZone(), forHTTPHeaderField = "X-Time-Zone")
        request.setValue(uiLanguage, forHTTPHeaderField = HttpHeaders.AcceptLanguage)
        val session = NSURLSession.sessionWithConfiguration(NSURLSessionConfiguration.ephemeralSessionConfiguration, UploadProgress(onProgress), null)
        val task = session.uploadTaskWithRequest(request, fromFile = NSURL.fileURLWithPath(path)) { data, response, error ->
            val status = (response as? NSHTTPURLResponse)?.statusCode?.toInt()
            val body = data?.let { d -> d.bytes?.readBytes(d.length.toInt()) }?.decodeToString().orEmpty()
            val result: ApiResult<Artifact> = when {
                error != null || status == null -> ApiResult.NetworkError(IOException(error?.localizedDescription ?: "no response"))
                status in 200..299 -> runCatching { ApiResult.Ok(WireJson.decodeFromString<Artifact>(body)) }.getOrElse { ApiResult.NetworkError(it) }
                else -> ApiResult.Failure(status, runCatching { WireJson.decodeFromString<ErrorEnvelope>(body).error }.getOrNull())
            }
            if (cont.isActive) cont.resume(result)
        }
        cont.invokeOnCancellation { task.cancel() }
        task.resume()
        session.finishTasksAndInvalidate()
    }

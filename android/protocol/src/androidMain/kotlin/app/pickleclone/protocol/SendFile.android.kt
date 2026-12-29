package app.pickleclone.protocol

import io.ktor.client.plugins.timeout
import io.ktor.client.request.setBody
import io.ktor.client.request.url
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import io.ktor.http.Url
import io.ktor.http.content.OutgoingContent
import io.ktor.utils.io.ByteWriteChannel
import io.ktor.utils.io.writeFully
import java.io.File

private class FileContent(private val path: String, private val size: Long, mime: String, private val onProgress: (Long) -> Unit) : OutgoingContent.WriteChannelContent() {
    override val contentLength: Long get() = size
    override val contentType: ContentType = runCatching { ContentType.parse(mime) }.getOrDefault(ContentType.Application.OctetStream)

    override suspend fun writeTo(channel: ByteWriteChannel) {
        File(path).inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            var sent = 0L
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                channel.writeFully(buffer, 0, n)
                channel.flush()
                sent += n
                onProgress(sent)
            }
        }
    }
}

internal actual suspend fun PickleApi.sendFile(url: Url, token: String, mime: String, path: String, size: Long, onProgress: (Long) -> Unit): ApiResult<Artifact> =
    http.apiRequest({
        method = HttpMethod.Post
        url(url)
        bearer(token)
        timeout { socketTimeoutMillis = FILE_TIMEOUT_MILLIS }
        setBody(FileContent(path, size, mime, onProgress))
    }) { res -> res.toResult { WireJson.decodeFromString<Artifact>(it) } }

package app.pickleclone.protocol

import io.ktor.client.request.header
import io.ktor.client.request.setBody
import io.ktor.client.request.url
import io.ktor.client.statement.bodyAsChannel
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import io.ktor.http.Url
import io.ktor.http.content.ByteArrayContent
import io.ktor.http.isSuccess
import io.ktor.utils.io.readAvailable
import kotlinx.io.buffered
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem

/** 올리기·받기가 아무것도 오가지 않은 채 기다리는 한도. 서버가 객체를 다 쓴 뒤에 답해 보통 요청보다 길다. */
internal const val FILE_TIMEOUT_MILLIS = 60_000L

/** 파일을 통째로 메모리에 들지 않고 `POST` 본문으로 보낸다. 플랫폼 클라이언트가 파일에서 바로 읽는다. */
internal expect suspend fun PickleApi.sendFile(url: Url, token: String, mime: String, path: String, size: Long, onProgress: (Long) -> Unit): ApiResult<Artifact>

suspend fun PickleApi.attachmentPolicy(token: String): ApiResult<AttachmentPolicy> =
    get("v1/attachments/policy", token) { WireJson.decodeFromString<AttachmentPolicy>(it) }

/** [clientId] 가 멱등 키다. 답을 잃고 다시 올리면 같은 첨부를 받는다. */
suspend fun PickleApi.uploadAttachment(token: String, clientId: String, file: PickedFile, onProgress: (Long) -> Unit): ApiResult<Artifact> =
    sendFile(endpoint("v1/attachments", query = mapOf("clientId" to clientId, "name" to file.name)), token, file.mime, file.path, file.size, onProgress)

suspend fun PickleApi.putThumbnail(token: String, id: String, jpeg: ByteArray): ApiResult<Unit> = http.apiRequest({
    method = HttpMethod.Put
    url(endpoint("v1/attachments/$id/thumbnail"))
    bearer(token)
    setBody(ByteArrayContent(jpeg, ContentType.Image.JPEG))
}) { it.toResult { } }

suspend fun PickleApi.thumbnail(token: String, id: String): ApiResult<ByteArray> = getBytes("v1/attachments/$id/thumbnail", token)

suspend fun PickleApi.deleteArtifact(token: String, id: String): ApiResult<Unit> =
    call(HttpMethod.Delete, endpoint("v1/artifacts/$id"), token) { }

/** 원본을 [path] 파일로 흘려 받는다. */
suspend fun PickleApi.downloadToFile(token: String, id: String, path: String): ApiResult<Unit> = http.apiRequest({
    url(endpoint("v1/artifacts/$id/download"))
    bearer(token)
}) { res ->
    if (res.status.isSuccess()) {
        val body = res.bodyAsChannel()
        SystemFileSystem.sink(Path(path)).buffered().use { sink ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val n = body.readAvailable(buffer, 0, buffer.size)
                if (n < 0) break
                sink.write(buffer, 0, n)
            }
        }
        ApiResult.Ok(Unit)
    } else {
        ApiResult.Failure(res.status.value, runCatching { WireJson.decodeFromString<ErrorEnvelope>(res.bodyAsText()).error }.getOrNull())
    }
}

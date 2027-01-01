package app.pickleclone.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** 말에 붙은 첨부 하나(`body.attachments`). `deleted` 면 「지운 파일」로 보인다. */
@Serializable
data class MessageAttachment(val artifactId: String, val name: String, val mime: String, val size: Long = 0, val deleted: Boolean = false, val scan: String? = null)

/** `GET /v1/attachments/policy`. 받기 전에는 서버의 기본 한도를 쓴다. */
@Serializable
data class AttachmentPolicy(
    val maxBytes: Long = 100L * 1024 * 1024,
    val maxPerMessage: Int = 20,
    val thumbnailMaxBytes: Int = 128 * 1024,
    /** 없으면 동영상을 붙이지 않는다. */
    val video: VideoPolicy? = null,
)

/** 휴대폰에서 동영상을 줄이는 값(명세 15 §3.2). */
@Serializable
data class VideoPolicy(val maxBytes: Long, val longEdge: Int, val bitrate: Int, val fps: Int, val maxSeconds: Int)

private val ATTACHMENTS = ListSerializer(MessageAttachment.serializer())

fun attachmentsOf(body: JsonObject): List<MessageAttachment> =
    body["attachments"]?.let { runCatching { WireJson.decodeFromJsonElement(ATTACHMENTS, it) }.getOrNull() }.orEmpty()

internal fun userBody(text: String, attachments: List<MessageAttachment>): JsonObject {
    val base = JsonObject(mapOf("text" to JsonPrimitive(text)))
    return if (attachments.isEmpty()) base else base.withAttachments(attachments)
}

internal fun JsonObject.withAttachments(attachments: List<MessageAttachment>) =
    JsonObject(this + ("attachments" to WireJson.encodeToJsonElement(ATTACHMENTS, attachments)))

package app.pickleclone.protocol

import kotlin.io.encoding.Base64
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.Serializable

@Serializable
data class LinkPreviewRequest(val messageId: String, val url: String)

@Serializable
data class LinkPreviewResponse(val title: String? = null, val description: String? = null, val image: String? = null)

class LinkPreview(val title: String, val description: String?, val image: ByteArray?)

/** 링크 미리보기. 서버가 받아 주고 앱은 바깥 주소에 닿지 않는다. 받은 것은 메모리에 둔다. */
class LinkPreviews(private val api: PickleApi, private val sessions: SessionManager) {
    private val cache = MutableStateFlow<Map<String, LinkPreview?>>(emptyMap())

    fun clear() {
        cache.value = emptyMap()
    }

    suspend fun preview(messageId: String, url: String): LinkPreview? {
        val key = "$messageId $url"
        cache.value.let { if (key in it) return it[key] }
        val response = (sessions.authorized { api.linkPreview(it, messageId, url) } as? ApiResult.Ok)?.value ?: return null
        val preview = response.title?.let { title ->
            LinkPreview(title, response.description, response.image?.let { runCatching { Base64.decode(it) }.getOrNull() })
        }
        cache.update { (it + (key to preview)).entries.toList().takeLast(CACHE).associate { e -> e.key to e.value } }
        return preview
    }

    private companion object {
        const val CACHE = 50
    }
}

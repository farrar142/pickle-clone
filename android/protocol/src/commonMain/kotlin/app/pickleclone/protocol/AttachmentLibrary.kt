package app.pickleclone.protocol

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update

sealed interface Thumbnail {
    class Ready(val bytes: ByteArray) : Thumbnail

    /** 지운 파일이다(410). */
    data object Gone : Thumbnail

    /** 작은 그림이 없거나 지금 못 받았다. */
    data object None : Thumbnail
}

/** 보낸 첨부를 다시 읽는 길: 작은 그림(메모리에 둔다)과 원본 받기. */
class AttachmentLibrary(private val api: PickleApi, private val sessions: SessionManager) {
    private val thumbnails = MutableStateFlow<Map<String, ByteArray>>(emptyMap())

    fun remember(id: String, bytes: ByteArray) = thumbnails.update { (it + (id to bytes)).entries.toList().takeLast(CACHE).associate { e -> e.key to e.value } }

    /** 지웠다는 소식: 기기에 둔 것을 버린다. */
    fun forget(id: String) = thumbnails.update { it - id }

    fun clear() {
        thumbnails.value = emptyMap()
    }

    suspend fun thumbnail(id: String): Thumbnail {
        thumbnails.value[id]?.let { return Thumbnail.Ready(it) }
        return when (val r = sessions.authorized { api.thumbnail(it, id) }) {
            is ApiResult.Ok -> Thumbnail.Ready(r.value).also { remember(id, r.value) }
            is ApiResult.Failure -> if (r.status == GONE) Thumbnail.Gone else Thumbnail.None
            is ApiResult.NetworkError -> Thumbnail.None
        }
    }

    /** 크게 볼 사진의 바이트. 올린 사진은 앱이 줄여 둔 것이라 메모리에 받는다. */
    suspend fun original(id: String): ApiResult<ByteArray> = sessions.authorized { api.artifactDownload(it, id) }

    /** 대화에 바로 그리는 서버의 그림. 작은 그림이 없어 원본을 받아 기억한다. */
    suspend fun picture(id: String): ByteArray? =
        thumbnails.value[id] ?: (original(id) as? ApiResult.Ok)?.value?.also { remember(id, it) }

    /** 원본을 [path] 에 받는다. */
    suspend fun download(id: String, path: String): ApiResult<Unit> = sessions.authorized { api.downloadToFile(it, id, path) }

    private companion object {
        const val CACHE = 100
        const val GONE = 410
    }
}

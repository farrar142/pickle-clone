package app.pickleclone.protocol

import kotlin.uuid.Uuid
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem

/** 고른 것을 앱 캐시에 옮겨 둔 파일. 사진은 줄이고 위치·기기 정보를 지운 것이다. */
class PickedFile(val path: String, val name: String, val mime: String, val size: Long, val preview: ByteArray? = null)

/**
 * 고르기가 넘기는 것. [load] 는 파일을 캐시에 옮긴다. 못 읽으면 null,
 * 크기가 넘으면 다 옮기지 않고 `maxBytes` 보다 큰 `size` 를 돌려준다.
 *
 * 동영상은 [load] 대신 [video] 를 쓴다. 정책대로 줄이고 위치 정보를 지운 사본을 만든다.
 * 못 줄이면 null(원본을 올리지 않는다), 정책보다 길면 [VideoTooLongException].
 */
class PickSource(
    val name: String,
    val mime: String,
    val video: (suspend (VideoPolicy) -> PickedFile?)? = null,
    val load: suspend (maxBytes: Long) -> PickedFile?,
)

class VideoTooLongException : Exception()

enum class UploadPhase { Uploading, Done, Failed }

data class PendingAttachment(
    /** 올리기의 `clientId`. 다시 올려도 같다. */
    val id: String,
    val name: String,
    val mime: String,
    val file: PickedFile? = null,
    val phase: UploadPhase = UploadPhase.Uploading,
    val progress: Float = 0f,
    val artifactId: String? = null,
    /** 보냈다가 거절돼 되돌아온 첨부. 파일은 없고 서버의 올리기를 그대로 다시 쓴다. */
    val returned: MessageAttachment? = null,
)

enum class AttachmentNotice { TooBig, TooMany, Video, VideoTooLong, Unreadable, StorageFull, ServerFull }

data class TrayState(
    val items: List<PendingAttachment> = emptyList(),
    val notice: AttachmentNotice? = null,
    /** 서버에 첨부 API 가 없으면(404) 고르기를 감춘다. */
    val supported: Boolean = true,
    val policy: AttachmentPolicy = AttachmentPolicy(),
    /** 서버 한도보다 적게 받는 곳(문제 신고)의 개수. */
    val limit: Int = Int.MAX_VALUE,
) {
    val remaining: Int get() = (minOf(policy.maxPerMessage, limit) - items.size).coerceAtLeast(0)

    /** 올리는 중이거나 실패한 것이 남아 있으면 보내지 못한다. */
    val canSend: Boolean get() = items.all { it.phase == UploadPhase.Done }
}

/**
 * 입력칸 위의 첨부. 고르자마자 올리고, 보낼 때 [take] 로 넘긴다. 메모리에만 두어 앱이 죽으면 버린다.
 * 화면 호출은 한 스레드(메인)에서만 온다.
 */
class AttachmentTray(
    private val api: PickleApi,
    private val sessions: SessionManager,
    private val scope: CoroutineScope,
    private val library: AttachmentLibrary,
    private val newClientId: () -> String = { Uuid.random().toString() },
    /** 서버의 동시 올리기 한도에 걸린 뒤의 기다림(시험에서 바꾼다). */
    private val busyWait: suspend () -> Unit = { delay(2_000) },
    private val limit: Int = Int.MAX_VALUE,
) {
    private val _state = MutableStateFlow(TrayState(limit = limit))
    val state: StateFlow<TrayState> = _state.asStateFlow()

    private val jobs = HashMap<String, Job>()

    /** 서버의 사용자당 동시 올리기 한도. */
    private val slots = Semaphore(2)

    private var policyKnown = false

    fun refreshPolicy() {
        scope.launch { fetchPolicy() }
    }

    private suspend fun fetchPolicy() {
        when (val r = sessions.authorized { api.attachmentPolicy(it) }) {
            is ApiResult.Ok -> {
                policyKnown = true
                _state.update { it.copy(policy = r.value, supported = true) }
            }
            is ApiResult.Failure -> if (r.status == 404) _state.update { it.copy(supported = false) }
            is ApiResult.NetworkError -> Unit
        }
    }

    /** 다른 앱에서 받은 것. 앱을 막 켠 때라 정책을 아직 못 받았으면 받은 뒤에 붙인다(동영상이 버려지지 않게). */
    fun addShared(sources: List<PickSource>) {
        if (policyKnown) return add(sources)
        scope.launch {
            fetchPolicy()
            add(sources)
        }
    }

    fun add(sources: List<PickSource>) {
        _state.update { it.copy(notice = null) }
        // 정책을 못 받았거나 줄일 수 없으면 동영상은 붙이지 않는다.
        val usable = sources.filterNot { it.mime.startsWith("video/") && (_state.value.policy.video == null || it.video == null) }
        if (usable.size < sources.size) notice(AttachmentNotice.Video)
        val room = _state.value.remaining
        if (usable.size > room) notice(AttachmentNotice.TooMany)
        for (source in usable.take(room)) {
            val id = newClientId()
            _state.update { it.copy(items = it.items + PendingAttachment(id, source.name, source.mime)) }
            jobs[id] = scope.launch { slots.withPermit { upload(id, source) } }
        }
    }

    /** 실패한 것을 눌러 다시 올린다. */
    fun retry(id: String) {
        val item = item(id)?.takeIf { it.phase == UploadPhase.Failed } ?: return
        val file = item.file ?: return
        _state.update { it.copy(notice = null) }
        patch(id) { it.copy(phase = UploadPhase.Uploading, progress = 0f) }
        jobs[id] = scope.launch { slots.withPermit { upload(id, PickSource(file.name, file.mime) { file }) } }
    }

    /** 올리는 중이면 취소하고, 이미 올렸으면 서버에서도 바로 지운다. */
    fun remove(id: String) {
        val item = item(id) ?: return
        jobs.remove(id)?.cancel()
        drop(id)
        item.file?.let(::discard)
        item.artifactId?.let { artifactId ->
            // 못 지워도 붙지 않은 올리기는 서버가 24시간 뒤 지운다.
            scope.launch { sessions.authorized { api.deleteArtifact(it, artifactId) } }
        }
    }

    /** 보낼 첨부를 넘기고 비운다. 다 올리기 전이면 아무것도 넘기지 않는다. */
    fun take(): List<MessageAttachment> {
        val s = _state.value
        if (!s.canSend) return emptyList()
        val out = s.items.mapNotNull { p ->
            p.returned?.let { return@mapNotNull it }
            val file = p.file ?: return@mapNotNull null
            MessageAttachment(p.artifactId ?: return@mapNotNull null, p.name, p.mime, file.size)
        }
        s.items.forEach { p -> p.file?.let(::discard) }
        jobs.clear()
        _state.update { it.copy(items = emptyList(), notice = null) }
        return out
    }

    /** 거절된 말의 첨부를 입력칸으로 되돌린다(명세 21 §16.2). */
    fun restore(attachments: List<MessageAttachment>) {
        _state.update { s ->
            s.copy(items = s.items + attachments.map { PendingAttachment(it.artifactId, it.name, it.mime, phase = UploadPhase.Done, progress = 1f, artifactId = it.artifactId, returned = it) })
        }
    }

    /** 로그아웃: 다른 계정에 남지 않게 비운다. */
    fun clear() {
        jobs.values.forEach { it.cancel() }
        jobs.clear()
        _state.value.items.forEach { p -> p.file?.let(::discard) }
        policyKnown = false
        _state.value = TrayState(limit = limit)
    }

    private suspend fun upload(id: String, source: PickSource) {
        val policy = _state.value.policy
        // 줄인 동영상을 다시 올릴 때는 video 가 없어 그대로 읽는다.
        val video = policy.video?.takeIf { source.video != null }
        val max = video?.let { minOf(it.maxBytes, policy.maxBytes) } ?: policy.maxBytes
        val file = try {
            if (video != null) source.video!!(video) else source.load(max)
        } catch (e: CancellationException) {
            throw e
        } catch (_: VideoTooLongException) {
            return reject(id, AttachmentNotice.VideoTooLong)
        } catch (_: Exception) {
            null
        }
        if (file == null) return reject(id, AttachmentNotice.Unreadable)
        if (file.size > max) {
            discard(file)
            return reject(id, if (video != null) AttachmentNotice.VideoTooLong else AttachmentNotice.TooBig)
        }
        patch(id) { it.copy(name = file.name, mime = file.mime, file = file) }
        var waits = 0
        while (true) {
            val r = sessions.authorized { token ->
                api.uploadAttachment(token, id, file) { sent -> patch(id) { it.copy(progress = if (file.size > 0) sent.toFloat() / file.size else 0f) } }
            }
            if (r is ApiResult.Failure && r.status == 429 && waits++ < MAX_BUSY_WAITS) {
                busyWait()
                continue
            }
            return finish(id, file, r)
        }
    }

    private suspend fun finish(id: String, file: PickedFile, r: ApiResult<Artifact>) {
        if (r !is ApiResult.Ok) {
            val failure = r as? ApiResult.Failure
            when (failure?.error?.code) {
                "file_too_large" -> return reject(id, AttachmentNotice.TooBig).also { discard(file) }
                "video_not_supported" -> return reject(id, AttachmentNotice.Video).also { discard(file) }
                "storage_quota" -> notice(AttachmentNotice.StorageFull)
                "server_full", "storage_unavailable" -> notice(AttachmentNotice.ServerFull)
            }
            patch(id) { it.copy(phase = UploadPhase.Failed) }
            return
        }
        val artifactId = r.value.id
        patch(id) { it.copy(artifactId = artifactId, progress = 1f) }
        file.preview?.let { preview ->
            library.remember(artifactId, preview)
            // 작은 그림은 없어도 첨부는 쓸 수 있다.
            sessions.authorized { api.putThumbnail(it, artifactId, preview) }
        }
        patch(id) { it.copy(phase = UploadPhase.Done) }
    }

    private fun item(id: String) = _state.value.items.firstOrNull { it.id == id }

    private fun patch(id: String, change: (PendingAttachment) -> PendingAttachment) =
        _state.update { s -> s.copy(items = s.items.map { if (it.id == id) change(it) else it }) }

    private fun drop(id: String) = _state.update { s -> s.copy(items = s.items.filterNot { it.id == id }) }

    private fun notice(n: AttachmentNotice) = _state.update { it.copy(notice = n) }

    private fun reject(id: String, n: AttachmentNotice) {
        drop(id)
        notice(n)
    }

    private fun discard(file: PickedFile) {
        runCatching { SystemFileSystem.delete(Path(file.path), mustExist = false) }
    }

    private companion object {
        const val MAX_BUSY_WAITS = 5
    }
}

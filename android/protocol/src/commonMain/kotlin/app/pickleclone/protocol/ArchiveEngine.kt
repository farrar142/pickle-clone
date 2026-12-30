package app.pickleclone.protocol

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** 보관함 > 아티팩트 목록. */
data class ArchiveState(
    val items: List<Artifact> = emptyList(),
    /** 다음 쪽 커서. 없으면 끝. */
    val next: String? = null,
    val loading: Boolean = false,
    /** 처음 목록을 받았다(그 전에는 「비었어요」를 보이지 않는다). */
    val loaded: Boolean = false,
    val error: Boolean = false,
    /** 마지막으로 누른 지우기가 안 됐다(오프라인 포함). */
    val deleteFailed: Boolean = false,
) {
    /** 화면에 그리는 순서: 최신 묶음이 위, 한 작업에서 나온 문서끼리는 쓴 순서(1편이 위)(S16). */
    val shown: List<Artifact> get() = seriesInWriteOrder(items)
}

/**
 * 최신 순 목록에서 같은 작업(`taskId`)의 문서가 이어진 덩어리만 뒤집는다. 묶음끼리는 최신 순 그대로라
 * 한 작업이 쓴 1·2·3편이 3→2→1 이 아니라 1→2→3 으로 선다. `taskId` 가 없는 문서는 그대로 둔다.
 */
fun seriesInWriteOrder(newestFirst: List<Artifact>): List<Artifact> {
    val out = ArrayList<Artifact>(newestFirst.size)
    var i = 0
    while (i < newestFirst.size) {
        val task = newestFirst[i].taskId
        var j = i + 1
        if (task != null) while (j < newestFirst.size && newestFirst[j].taskId == task) j++
        out.addAll(if (j - i > 1) newestFirst.subList(i, j).asReversed() else newestFirst.subList(i, j))
        i = j
    }
    return out
}

/** md 보기 시트. */
sealed interface ViewerState {
    val artifactId: String

    data class Loading(override val artifactId: String, val artifact: Artifact?) : ViewerState

    /** `html` 은 서버가 정화한 문서. `artifact` 는 저장·공유에 쓰는 메타. */
    data class Ready(override val artifactId: String, val artifact: Artifact, val html: String) : ViewerState

    /** 글이 아닌 파일이라 시트가 펴 보이지 않는다. 화면이 보관함과 같게 연다. */
    data class Outside(override val artifactId: String, val artifact: Artifact) : ViewerState

    /** `name` 은 실패했어도 머리에 보일 파일 이름(목록 메타나 카드가 알려 준 것). `offline` 은 네트워크가 안 닿아서다. */
    data class Failed(override val artifactId: String, val notFound: Boolean, val name: String? = null, val offline: Boolean = false) : ViewerState
}

/**
 * 보관함 목록과 md 보기. 안드로이드에 기대지 않아 JVM 에서 시험한다.
 * 새로 만들어진 파일(`artifact.created`)은 목록 맨 위에 붙고, 이미 있는 id 는 다시 붙이지 않는다.
 */
class ArchiveEngine(
    private val api: PickleApi,
    private val sessions: SessionManager,
    private val scope: CoroutineScope,
    /** 마지막으로 받은 첫 쪽을 읽고 쓴다. 오프라인 첫 실행에서 지난 목록을 보이는 데 쓴다(S20). */
    private val cache: ArchiveCache = ArchiveCache.None,
) {
    private val _state = MutableStateFlow(ArchiveState())
    val state: StateFlow<ArchiveState> = _state.asStateFlow()

    private val _viewer = MutableStateFlow<ViewerState?>(null)
    val viewer: StateFlow<ViewerState?> = _viewer.asStateFlow()

    /** 처음 쪽부터 다시 받는다. 받는 동안에도 이미 보이는 목록은 그대로 둔다. */
    fun refresh() {
        scope.launch { fetch(cursor = null, replace = true) }
    }

    /** 다음 쪽(「더 보기」 스크롤 끝). 이미 받는 중이거나 끝이면 아무 일도 안 한다. */
    fun loadMore() {
        val s = _state.value
        val cursor = s.next ?: return
        if (s.loading) return
        scope.launch { fetch(cursor, replace = false) }
    }

    /** `artifact.created`: 맨 위에 붙인다. */
    fun onCreated(a: Artifact) {
        _state.value = _state.value.let { s -> if (s.items.any { it.id == a.id }) s else s.copy(items = listOf(a) + s.items) }
    }

    /** `artifact.deleted` 또는 이 기기의 지우기: 목록과 열린 시트에서 뺀다. */
    fun onDeleted(artifactId: String) {
        val s = _state.value
        if (s.items.any { it.id == artifactId }) _state.value = s.copy(items = s.items.filterNot { it.id == artifactId })
        // 목록을 아직 읽지 않았어도 저장해 둔 첫 쪽에는 남아 있을 수 있다.
        val kept = cache.load()
        if (kept.any { it.id == artifactId }) cache.save(kept.filterNot { it.id == artifactId })
        if (_viewer.value?.artifactId == artifactId) _viewer.value = null
    }

    /** 지운다. 되돌릴 수 없어 화면이 먼저 확인받는다. 서버에 닿지 못하면 그대로 둔다. */
    fun delete(artifactId: String) {
        _state.value = _state.value.copy(deleteFailed = false)
        scope.launch {
            if (sessions.authorized { api.deleteArtifact(it, artifactId) } is ApiResult.Ok) onDeleted(artifactId)
            else _state.value = _state.value.copy(deleteFailed = true)
        }
    }

    /** 파일을 연다. 글은 md 보기 시트, 나머지는 [ViewerState.Outside]. 목록에 없는 id(채팅 파일 카드)면 메타를 따로 받는다. */
    fun open(artifactId: String, nameHint: String? = null) {
        val known = _state.value.items.firstOrNull { it.id == artifactId }
        _viewer.value = ViewerState.Loading(artifactId, known)
        scope.launch {
            val meta = known ?: when (val r = sessions.authorized { api.artifact(it, artifactId) }) {
                is ApiResult.Ok -> r.value
                is ApiResult.Failure -> return@launch fail(artifactId, r.status == 404, nameHint)
                is ApiResult.NetworkError -> return@launch fail(artifactId, false, nameHint, offline = true)
            }
            if (!meta.mime.startsWith("text/")) return@launch setIfCurrent(artifactId, ViewerState.Outside(artifactId, meta))
            when (val r = sessions.authorized { api.artifactRender(it, artifactId) }) {
                is ApiResult.Ok -> setIfCurrent(artifactId, ViewerState.Ready(artifactId, meta, r.value))
                is ApiResult.Failure -> fail(artifactId, r.status == 404, meta.name)
                is ApiResult.NetworkError -> fail(artifactId, false, meta.name, offline = true)
            }
        }
    }

    fun closeViewer() {
        _viewer.value = null
    }

    /** 원본 md. 저장·공유가 쓴다. 실패하면 null. */
    suspend fun download(artifactId: String): ByteArray? = (sessions.authorized { api.artifactDownload(it, artifactId) } as? ApiResult.Ok)?.value

    /** 원본을 [path] 파일로 흘려 받는다. 큰 첨부의 저장·공유가 쓴다. */
    suspend fun downloadTo(artifactId: String, path: String): Boolean = sessions.authorized { api.downloadToFile(it, artifactId, path) } is ApiResult.Ok

    /** 로그아웃: 다른 계정에 남지 않게 비운다. */
    fun clear() {
        _state.value = ArchiveState()
        _viewer.value = null
    }

    private fun fail(id: String, notFound: Boolean, name: String? = null, offline: Boolean = false) = setIfCurrent(id, ViewerState.Failed(id, notFound, name, offline))

    // 시트를 닫았거나 다른 문서로 바꿨으면 늦게 온 답은 버린다.
    private fun setIfCurrent(id: String, v: ViewerState) {
        if (_viewer.value?.artifactId == id) _viewer.value = v
    }

    private suspend fun fetch(cursor: String?, replace: Boolean) {
        _state.value = _state.value.copy(loading = true, error = false)
        when (val r = sessions.authorized { api.artifacts(it, cursor) }) {
            is ApiResult.Ok -> {
                if (cursor == null) cache.save(r.value.items)
                _state.value = _state.value.let { s ->
                val known = if (replace) emptySet() else s.items.mapTo(HashSet()) { it.id }
                // 새로고침은 서버 순서를 따르되, 그 사이 이벤트로 붙은 더 새 것은 앞에 남긴다.
                val fresh = r.value.items.filter { it.id !in known }
                val keptNewer = if (replace) s.items.filter { it.id !in r.value.items.mapTo(HashSet()) { a -> a.id } && it.createdAt > (r.value.items.firstOrNull()?.createdAt ?: "") } else emptyList()
                s.copy(items = if (replace) keptNewer + fresh else s.items + fresh, next = r.value.next, loading = false, loaded = true)
                }
            }
            is ApiResult.NetworkError -> _state.value = _state.value.let { s ->
                // 앱을 오프라인으로 처음 열었으면 마지막으로 받아 둔 목록을 보인다. 오류 표시는 남겨 다시 받을 수 있다.
                val cached = if (cursor == null && !s.loaded) cache.load() else emptyList()
                if (cached.isEmpty()) s.copy(loading = false, error = true) else s.copy(items = cached, loading = false, loaded = true, error = true)
            }
            else -> _state.value = _state.value.copy(loading = false, error = true)
        }
    }
}

private const val CACHED_ITEMS = 50

/** 보관함 첫 쪽의 기기 보관. */
interface ArchiveCache {
    fun load(): List<Artifact>

    fun save(items: List<Artifact>)

    object None : ArchiveCache {
        override fun load() = emptyList<Artifact>()

        override fun save(items: List<Artifact>) {}
    }
}

/** [SessionStore] 에 JSON 으로 둔다. 깨졌거나 모르는 값이면 없는 것으로 친다. */
class StoreArchiveCache(private val store: SessionStore) : ArchiveCache {
    private val json = kotlinx.serialization.json.Json { ignoreUnknownKeys = true }
    private val ser = kotlinx.serialization.builtins.ListSerializer(Artifact.serializer())

    override fun load(): List<Artifact> = store.archiveCache()?.let { runCatching { json.decodeFromString(ser, it) }.getOrNull() } ?: emptyList()

    override fun save(items: List<Artifact>) = store.setArchiveCache(json.encodeToString(ser, items))
}

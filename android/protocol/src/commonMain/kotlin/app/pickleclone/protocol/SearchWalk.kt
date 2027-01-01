package app.pickleclone.protocol

/** 검색 결과가 속한 대화. 이전·다음은 같은 대화 안의 결과끼리 오간다. */
private val SearchHit.talk: String
    get() = when (kind) {
        "peer" -> "peer:$errandId"
        "phone" -> "phone:$phoneCallId"
        else -> "chat"
    }

/**
 * 들어간 대화의 결과를 오간다. [loaded] 는 지금까지 받은 결과(최신이 앞), [next] 는 더 오래된 쪽의 커서.
 * 이전은 더 오래된 말, 다음은 더 새 말이다.
 */
data class SearchWalk(
    val word: String,
    val loaded: List<SearchHit>,
    val next: String?,
    val current: SearchHit,
) {
    private val same: List<SearchHit> get() = loaded.filter { it.talk == current.talk }
    private val at: Int get() = same.indexOf(current)

    val hasNewer: Boolean get() = at > 0

    /** 더 받아 보아야 아는 것도 있다고 본다. */
    val hasOlder: Boolean get() = at < same.lastIndex || next != null

    fun newer(): SearchWalk = if (hasNewer) copy(current = same[at - 1]) else this

    /** 받은 것에 없으면 같은 대화의 결과가 나오거나 끝날 때까지 [find] 로 더 받는다. 못 받으면 받은 데까지 둔다. */
    suspend fun older(find: ChatSearch): SearchWalk {
        var walk = this
        while (walk.at >= walk.same.lastIndex) {
            val cursor = walk.next ?: return walk
            val page = (find.search(walk.word, cursor) as? ApiResult.Ok)?.value ?: return walk
            walk = walk.copy(loaded = walk.loaded + page.results, next = page.next)
        }
        return walk.copy(current = walk.same[walk.at + 1])
    }
}

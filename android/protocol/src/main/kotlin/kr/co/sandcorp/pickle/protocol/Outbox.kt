package kr.co.sandcorp.pickle.protocol

/**
 * 서버에 아직 안 닿은 내 말. 앱을 껐다 켜도 남도록 저장한다.
 * 허락 카드 버튼 답이면 [requestId]·[optionId] 가 있고 말풍선은 만들지 않는다(서버가 만든다).
 */
data class OutboxEntry(val clientId: String, val text: String, val requestId: String? = null, val optionId: String? = null)

interface OutboxStore {
    fun load(): List<OutboxEntry>

    fun save(entries: List<OutboxEntry>)
}

class InMemoryOutboxStore : OutboxStore {
    @Volatile private var entries: List<OutboxEntry> = emptyList()

    override fun load(): List<OutboxEntry> = entries

    override fun save(entries: List<OutboxEntry>) {
        this.entries = entries
    }
}

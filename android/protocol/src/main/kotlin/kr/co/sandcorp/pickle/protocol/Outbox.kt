package kr.co.sandcorp.pickle.protocol

/** 서버에 아직 안 닿은 내 말. 앱을 껐다 켜도 남도록 저장한다. */
data class OutboxEntry(val clientId: String, val text: String)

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

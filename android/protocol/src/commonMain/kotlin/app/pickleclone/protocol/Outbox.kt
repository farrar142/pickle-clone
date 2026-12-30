package app.pickleclone.protocol

import kotlin.concurrent.Volatile

/**
 * 서버에 아직 안 닿은 내 말. 앱을 껐다 켜도 남도록 저장한다.
 * [requestId] 가 있으면 확인 못 받은 허락 버튼 답의 표식이다. 「보내지 못했어요」를 보이는 데만 쓰고 다시 보내지 않는다.
 */
data class OutboxEntry(val clientId: String, val text: String, val requestId: String? = null, val attachments: List<MessageAttachment> = emptyList(), val replyTo: ReplyQuote? = null)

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

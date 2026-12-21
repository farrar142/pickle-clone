package kr.co.sandcorp.pickle.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement

/** 카드 하나의 상태 스냅샷과 그것이 반영한 이벤트 번호. */
data class CardSnapshot(val state: JsonElement, val eventSeq: Long, val appliedOps: List<JsonArray> = emptyList())

/**
 * 카드 상태의 `eventSeq` 규칙(명세 §6): 스냅샷이 반영한 번호 이하의 `card.patch` 는 버린다.
 * 스냅샷(`GET /v1/messages`·`/v1/cards/{id}`)과 실시간 패치가 겹쳐도 같은 연산이 두 번 적용되지 않는다.
 * JSON Patch 적용 자체는 카드 화면 티켓에서 붙인다 — 여기서는 어떤 패치가 살아남는지만 정한다.
 */
class CardTracker {
    private val cards = HashMap<String, CardSnapshot>()

    fun snapshot(cardId: String): CardSnapshot? = cards[cardId]

    /** 스냅샷을 받았다. 이미 더 새 것이 있으면 그대로 둔다. */
    fun loadSnapshot(cardId: String, state: JsonElement, eventSeq: Long) {
        val cur = cards[cardId]
        if (cur == null || eventSeq > cur.eventSeq) cards[cardId] = CardSnapshot(state, eventSeq)
    }

    /** @return 패치를 받아들였으면 true, 이미 반영된 번호라 버렸으면 false. */
    fun onPatch(cardId: String, eventId: Long, ops: JsonArray): Boolean {
        val cur = cards[cardId] ?: return false
        if (eventId <= cur.eventSeq) return false
        cards[cardId] = cur.copy(eventSeq = eventId, appliedOps = cur.appliedOps + listOf(ops))
        return true
    }
}

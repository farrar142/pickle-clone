package app.pickleclone.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement

/** 카드 하나의 상태 스냅샷과 그것이 반영한 이벤트 번호. */
data class CardSnapshot(val state: JsonElement, val eventSeq: Long, val appliedOps: List<JsonArray> = emptyList())

/**
 * 카드 상태의 `eventSeq` 규칙(명세 §6): 스냅샷이 반영한 번호 이하의 `card.patch` 는 버린다.
 * 스냅샷(`GET /v1/messages`·`/v1/cards/{id}`)과 실시간 패치가 겹쳐도 같은 연산이 두 번 적용되지 않는다.
 * 살아남은 패치는 상태에 바로 적용한다([JsonPatch]) — `state` 는 늘 지금 모습이고 `appliedOps` 는 적용한 연산의 기록이다.
 */
class CardTracker {
    private val cards = HashMap<String, CardSnapshot>()

    fun clear() = cards.clear()

    fun snapshot(cardId: String): CardSnapshot? = cards[cardId]

    /** 지금 가진 모든 카드(화면이 읽는다). */
    fun all(): Map<String, CardSnapshot> = cards.toMap()

    /** 스냅샷을 받았다. 이미 더 새 것이 있으면 그대로 둔다. */
    fun loadSnapshot(cardId: String, state: JsonElement, eventSeq: Long): Boolean {
        val cur = cards[cardId]
        if (cur != null && eventSeq <= cur.eventSeq) return false
        cards[cardId] = CardSnapshot(state, eventSeq)
        return true
    }

    /** @return 패치를 받아들였으면 true, 이미 반영된 번호라 버렸으면 false. */
    fun onPatch(cardId: String, eventId: Long, ops: JsonArray): Boolean {
        val cur = cards[cardId] ?: return false
        if (eventId <= cur.eventSeq) return false
        cards[cardId] = CardSnapshot(JsonPatch.apply(cur.state, ops), eventId, cur.appliedOps + listOf(ops))
        return true
    }
}

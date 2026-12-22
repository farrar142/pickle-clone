package kr.co.sandcorp.pickle.protocol

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * 내 말(또는 고른 선택지)을 보냈는데 피클의 답이 아직 안 온 상태. 답의 첫 조각이 오면 마지막 줄이 피클의 것이 되어 꺼진다.
 * 못 보낸 말(`failed`)과 아직 서버에 안 닿은 말(`pending`)은 답을 기다리는 게 아니다 — 피클은 그 말을 받지 않았다.
 * 허락 카드 버튼으로 답한 말풍선도 답을 기다리는 게 아니다 — 작업 카드가 이어 간다.
 */
val ChatState.awaitingReply: Boolean
    get() {
        val last = items.lastOrNull() ?: return false
        if (last.failed || last.pending) return false
        val choice = last.choice
        if (choice != null) return choice.selected != null
        return last.role == "user" && !isButtonAnswer(last)
    }

private fun ChatState.isButtonAnswer(last: ChatItem): Boolean {
    val card = items.getOrNull(items.lastIndex - 1)?.cardId?.let { cards[it] }?.state as? JsonObject ?: return false
    return (card["answeredBy"] as? JsonPrimitive)?.content == "button" && (card["answerText"] as? JsonPrimitive)?.content == last.text
}

package app.pickleclone.ui

import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** 답해야 닫히는 카드(허락·입력 카드)가 아직 열려 있다. */
fun ChatItem.isOpenCard(state: ChatState): Boolean = cardId?.let { state.isOpen(it) } == true

fun ChatState.isOpen(cardId: String): Boolean {
    val card = cards[cardId]?.state as? JsonObject ?: return false
    return (card["status"] as? JsonPrimitive)?.content == "open"
}

/** 입력칸이 있는 카드. */
val ChatItem.isInputCard: Boolean get() = bundleRef?.startsWith("vault-card@") == true

/** 내가 답해야 하는 카드. 연결 제안·먼저 말하기의 제안·자동화 제안은 급하지 않아 넣지 않는다. */
fun ChatItem.isDecisionCard(state: ChatState): Boolean =
    isOpenCard(state) && bundleRef?.startsWith("connect-card@") != true && bundleRef?.startsWith("offer-card@") != true && bundleRef?.startsWith("suggestion-card@") != true && !isAnswered(state) &&
        (cardId?.let { state.cards[it] }?.state as? JsonObject)?.let(::waitsForPc) != true

/** 꺼진 PC 가 켜지기를 기다리는 카드: 답할 것이 아니라 기다리는 중이다(명세 08 §15). 고를 것은 「그만두기」 하나다. */
fun waitsForPc(card: JsonObject): Boolean =
    (card["emoji"] as? JsonPrimitive)?.content == "💻" &&
        ((card["options"] as? JsonArray)?.singleOrNull() as? JsonObject)?.get("id") == JsonPrimitive("stop")

private fun ChatItem.isAnswered(state: ChatState): Boolean =
    (cardId?.let { state.cards[it] }?.state as? JsonObject)?.let(state::awaitsAnswer) == true

/** 이 카드에서 눌러 답을 보낸 선택지. */
fun ChatState.pressedOption(card: JsonObject): JsonObject? {
    val id = pressed[(card["requestId"] as? JsonPrimitive)?.content] ?: return null
    return (card["options"] as? JsonArray)?.filterIsInstance<JsonObject>()?.firstOrNull { (it["id"] as? JsonPrimitive)?.content == id }
}

/**
 * 답을 보내 확정을 기다리는 허락 카드라 버튼을 그리지 않는다. 끝내 확정이 없으면 버튼을 다시 열지만,
 * 결제·주문처럼 `unconfirmedText` 가 있는 선택지는 두 번 하지 않게 열지 않는다.
 */
fun ChatState.awaitsAnswer(card: JsonObject): Boolean {
    val requestId = (card["requestId"] as? JsonPrimitive)?.content ?: return false
    return requestId in answering || (requestId in answerUnconfirmed && pressedOption(card)?.containsKey("unconfirmedText") == true)
}

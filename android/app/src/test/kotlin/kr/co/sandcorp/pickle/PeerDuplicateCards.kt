package kr.co.sandcorp.pickle

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kr.co.sandcorp.pickle.interpreter.Bundle
import kr.co.sandcorp.pickle.interpreter.parseBundle
import kr.co.sandcorp.pickle.protocol.CardSnapshot
import kr.co.sandcorp.pickle.protocol.ChatItem
import java.io.File

/**
 * 같은 사람에게 부탁 둘, 둘 다 거절: 용건마다 보낼 때의 카드와 결과 카드.
 * 첫 결과 카드는 물은 말이 있고 둘째는 옛 것처럼 없다.
 */
internal fun twoDeclinedErrands(): Pair<List<ChatItem>, Map<String, CardSnapshot>> {
    val asks = listOf("e1" to "김밥 예약해 줄 수 있어?", "e2" to "토요일 행사 사진을 모아서 금요일 저녁까지 보내 줄 수 있어?")
    fun card(errand: String, line: String) =
        """{"errandId":"$errand","title":"민수","firstLine":"$line","firstExternal":false,"statusText":"하지 않기로 했어요","resultKind":"no","status":"closed","peerText":null,"peerSource":null,"rows":[],"proposalId":null,"version":0,"approveLabel":"확정","rejectLabel":"안 할래요"}"""
    fun result(errand: String, line: String?) =
        """{"errandId":"$errand","title":"민수",${line?.let { "\"firstLine\":\"$it\",\"firstExternal\":false," }.orEmpty()}"outcome":"하지 않기로 했어요","resultKind":"no","peerText":null,"peerSource":null,"rows":[]}"""
    val states = listOf(
        "peer-card" to card("e1", asks[0].second),
        "peer-card" to card("e2", asks[1].second),
        "peer-result" to result("e1", asks[0].second),
        "peer-result" to result("e2", null),
    )
    val items = states.mapIndexed { i, (bundle, _) ->
        ChatItem("m:$i", "$i", null, "pickle", "card", Json.parseToJsonElement("""{"cardId":"c$i","bundleRef":"$bundle@1"}""").jsonObject, i + 1L)
    }
    return items to states.mapIndexed { i, (_, state) -> "c$i" to CardSnapshot(Json.parseToJsonElement(state), 1) }.toMap()
}

internal fun twoDeclinedBundles(): Map<String, Bundle> = listOf("peer-card", "peer-result").associate {
    "$it@1" to parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/$it.bundle.json").readText())!!
}

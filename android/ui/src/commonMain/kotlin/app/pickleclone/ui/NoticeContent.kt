package app.pickleclone.ui

import app.pickleclone.protocol.CardSnapshot
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import org.jetbrains.compose.resources.getString
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.notice_choice
import app.pickleclone.ui.resources.notice_failed
import app.pickleclone.ui.resources.notice_input
import app.pickleclone.ui.resources.notice_permission
import app.pickleclone.ui.resources.notice_takeover
import app.pickleclone.ui.resources.notice_input_login
import app.pickleclone.ui.resources.notice_input_code
import app.pickleclone.ui.resources.notice_input_card
import app.pickleclone.ui.resources.notice_input_secret
import app.pickleclone.ui.resources.notice_input_access
import app.pickleclone.ui.resources.notice_input_card_site
import app.pickleclone.ui.resources.notice_input_item_site
import app.pickleclone.ui.resources.notice_ring_body
import app.pickleclone.ui.resources.notice_ring_title

/** 푸시 데이터 하나가 만드는 알림. 같은 [id] 는 덮어쓴다. */
data class NoticeContent(val id: String, val type: String, val title: String, val body: String? = null, val cardId: String? = null, val replies: Boolean = false)

private val TASK_UNABLE = listOf("하지 못했어요", "Couldn’t do it", "できませんでした", "無法完成", "Yapılamadı")

/**
 * 서버의 데이터 메시지를 알림으로 옮긴다. 안드로이드의 `PushNotifier` 와 같은 글이다.
 * 떠 있는 표시만 고치는 것(`task_progress`·`phone_live`)과 지우는 것, 글이 없는 것은 null.
 */
suspend fun noticeContent(data: Map<String, String>): NoticeContent? {
    fun value(key: String) = data[key]?.takeIf { it.isNotBlank() }
    val type = value("type") ?: return null
    if (type == "task_progress" || type == "phone_live" || data["ended"] != null) return null
    val cardId = value("cardId")
    val title = value("title")
    return when (type) {
        "task_done" -> {
            val summary = data["summary"].orEmpty()
            val unable = TASK_UNABLE.firstOrNull(summary::startsWith)
            val failed = data["status"] == "failed" || unable != null
            val label = getString(Res.string.notice_failed)
            val rest = summary.removePrefix(unable.orEmpty()).removePrefix(" · ").takeIf { it.isNotBlank() }
            NoticeContent(value("taskId") ?: return null, type, if (failed) label else title ?: return null, rest ?: title, cardId, replies = true)
        }
        "permission_request" -> {
            val phrase = when {
                data["choice"] == "1" -> Res.string.notice_choice
                data["input"] == "1" -> Res.string.notice_input
                else -> Res.string.notice_permission
            }
            NoticeContent(value("requestId") ?: return null, type, getString(phrase), title, cardId)
        }
        "peer" -> NoticeContent(value("errandId") ?: return null, type, title ?: return null, value("body"), cardId, replies = data["ask"] != "1")
        else -> NoticeContent(value("phoneCallId") ?: value("scheduleId") ?: value("connectionId") ?: type, type, title ?: return null, value("body"), cardId, replies = type == "schedule" || type == "briefing" || type == "suggestion")
    }
}

private fun JsonObject.text(key: String): String? = (this[key] as? JsonPrimitive)?.contentOrNull

/** 앱을 나갈 때 아직 답을 기다리는 허락·입력 요청. 앞에 있는 동안 버린 푸시를 대신한다. */
suspend fun pendingRequestData(cards: Map<String, CardSnapshot>, answering: Set<String>): List<Map<String, String>> = cards.mapNotNull { (cardId, card) ->
    val state = card.state as? JsonObject ?: return@mapNotNull null
    val requestId = state.text("requestId") ?: return@mapNotNull null
    if (state.text("status") != "open" || requestId in answering) return@mapNotNull null
    buildMap {
        put("type", "permission_request")
        put("requestId", requestId)
        put("cardId", cardId)
        val form = state.text("form")
        val title = when {
            form != null -> inputTitle(form, state)
            state.text("host") != null -> getString(Res.string.notice_takeover)
            else -> state.text("title")
        }
        title?.let { put("title", it) }
        if (state.text("form") != null || state.text("host") != null) put("input", "1")
        if (card.state.isChoice()) put("choice", "1")
    }
}

/** 입력 카드의 알림 본문. 서버가 푸시에 싣는 제목과 같은 말이다. */
private suspend fun inputTitle(form: String, state: JsonObject): String = when (form) {
    "login" -> getString(Res.string.notice_input_login, state.text("site").orEmpty())
    "code" -> getString(Res.string.notice_input_code, state.text("site").orEmpty())
    "card" -> getString(Res.string.notice_input_card)
    "access" -> getString(Res.string.notice_input_access)
    "card_site" -> getString(Res.string.notice_input_card_site)
    "item_site" -> getString(Res.string.notice_input_item_site)
    else -> state.text("label") ?: getString(Res.string.notice_input_secret)
}

/** 걸려 오는 전화를 두고 나갔을 때의 알림. */
suspend fun ringingData(phoneCallId: String, label: String): Map<String, String> = mapOf(
    "type" to "phone",
    "phoneCallId" to phoneCallId,
    "title" to getString(Res.string.notice_ring_title),
    "body" to getString(Res.string.notice_ring_body, label),
)

/** 답했거나 닫힌 요청. 떠 있는 알림을 거둔다. */
fun answeredRequests(cards: Collection<CardSnapshot>): List<String> = cards.mapNotNull { card ->
    val state = card.state as? JsonObject ?: return@mapNotNull null
    state.text("requestId")?.takeIf { state.text("status") != "open" }
}

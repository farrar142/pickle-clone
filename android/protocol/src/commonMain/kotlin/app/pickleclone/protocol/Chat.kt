package app.pickleclone.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.longOrNull

/** 서버의 말풍선 한 줄(`message.kind`: text·card·file·choice). */
@Serializable
data class WireMessage(
    val id: String,
    val seq: Long? = null,
    val role: String,
    val kind: String,
    val body: JsonObject = JsonObject(emptyMap()),
    val createdAt: String = "",
    /** 답장한 말(명세 18 §5). */
    val replyTo: ReplyQuote? = null,
) {
    /** `kind: text` 의 글. */
    val text: String? get() = body["text"]?.jsonPrimitive?.contentOrNull
}

@Serializable
data class MessagesResponse(
    val messages: List<WireMessage>,
    val lastEventId: Long,
    val serverTime: String = "",
    /** 처음 받는 목록에만: 범위 밖의 것까지 답을 기다리는 카드 전부(오래된 것부터). */
    val openCards: List<OpenCard> = emptyList(),
)

@Serializable
data class OpenCard(val cardId: String, val state: JsonElement, val eventSeq: Long)

/** `state` 는 `claimed`·`sealed`·`cancelled`. */
data class TransferChange(val requestId: String, val state: String)

/** 서버 → 앱. 번호(`id`)가 있는 것만 재생 대상이다(`status.changed` 와 `message.ack` 는 없다). */
sealed class ServerEvent(val id: Long?) {
    class Hello(val lastEventId: Long, val status: String?, val serverTime: String? = null) : ServerEvent(null)

    class MessageCreated(id: Long?, val message: WireMessage) : ServerEvent(id)
    /** 이미 낸 말풍선의 글이 바뀌었다. */
    class MessageUpdated(id: Long?, val message: WireMessage) : ServerEvent(id)

    class MessageAck(val clientId: String, val messageId: String) : ServerEvent(null)

    /** 서버가 이 말을 받지 않았다(`onboarding_required`·`rate_limited` 등). */
    class Error(val code: String, val clientId: String?, val requestId: String? = null) : ServerEvent(null)

    /** 서버가 버튼 답을 받았다(확정은 아직). */
    class PermissionReceived(val requestId: String) : ServerEvent(null)

    class StatusChanged(val text: String?) : ServerEvent(null)

    /** 내 말의 전달(`delivered`)·읽음(`read`). 번호가 없다(명세 21 §16.2). */
    class MessageReceipt(val messageIds: List<String>, val state: String) : ServerEvent(null)

    /** FCM 없이 띄운 서버의 알림. FCM 데이터 메시지와 같은 값이고 번호가 없다. */
    class Push(val data: Map<String, String>) : ServerEvent(null)

    class PickleReady(id: Long?) : ServerEvent(id)

    class CardCreated(id: Long?, val cardId: String, val messageId: String, val bundleRef: String, val state: JsonElement) : ServerEvent(id)

    class CardPatch(id: Long?, val cardId: String, val ops: JsonArray) : ServerEvent(id)

    class ArtifactCreated(id: Long?, val artifact: JsonObject) : ServerEvent(id)

    class AutonomyChanged(id: Long?, val autonomy: String) : ServerEvent(id)

    /** [fromSeq] 부터 뒤의 말풍선이 안 보인다(명세 18 §5). */
    class MessagesRewound(id: Long?, val fromSeq: Long) : ServerEvent(id)

    /** 보관함 항목이 지워졌다(명세 15 §9.2). */
    class ArtifactDeleted(id: Long?, val artifactId: String) : ServerEvent(id)

    /** 서버가 이 휴대폰에 일을 시킨다(명세 15 §7). `deviceId` 가 내 것일 때만 한다. */
    class DeviceRequest(id: Long?, val requestId: String, val deviceId: String, val kind: String, val params: JsonObject) : ServerEvent(id)

    /** 모르는 종류. 번호가 있으면 이어받기 위해 번호만 받아들인다. */
    /** 연락처나 「추가 대화」가 바뀌었다. 받으면 다시 조회한다. */
    class ContactsChanged(id: Long?) : ServerEvent(id)

    /** 보관함 키 옮기기 요청이 바뀌었다(명세 13). 번호가 없다. */
    class TransferChanged(val change: TransferChange) : ServerEvent(null)
    /** PC 가 붙거나 떨어졌다. 목록은 다시 읽는다. */
    class PcStatus(id: Long?) : ServerEvent(id)

    /** 용건 하나가 바뀌었다. 받으면 다시 조회한다. */
    class PeerChanged(id: Long?, val errandId: String) : ServerEvent(id)

    /** 연결·예약·기억이 바뀌었다(`connection.updated`·`connection.failed`·`schedule.updated`·`memory.updated`). 받으면 다시 조회한다. 통화·연습 전화 상태(`call.changed`·`phone.changed`)도 여기로 온다. */
    class Proactive(id: Long?, val type: String, val payload: JsonObject) : ServerEvent(id)

    class Unknown(id: Long?, val type: String) : ServerEvent(id)
}

/** 틀이 깨졌거나 모르는 꼴이면 null. */
fun parseServerEvent(text: String): ServerEvent? = try {
    val o = WireJson.parseToJsonElement(text).jsonObject
    val type = o["type"]?.jsonPrimitive?.content ?: return null
    val id = o["id"]?.jsonPrimitive?.longOrNull
    val p = (o["payload"] as? JsonObject) ?: JsonObject(emptyMap())
    when (type) {
        "hello" -> ServerEvent.Hello(p["lastEventId"]!!.jsonPrimitive.long, p["status"].asStringOrNull(), p["serverTime"].asStringOrNull())
        "message.created" -> ServerEvent.MessageCreated(id, WireJson.decodeFromJsonElement(WireMessage.serializer(), p["message"]!!))
        "message.updated" -> ServerEvent.MessageUpdated(id, WireJson.decodeFromJsonElement(WireMessage.serializer(), p["message"]!!))
        "message.ack" -> ServerEvent.MessageAck(p["clientId"]!!.jsonPrimitive.content, p["messageId"]!!.jsonPrimitive.content)
        "error" -> ServerEvent.Error(p["code"]?.jsonPrimitive?.content.orEmpty(), p["clientId"].asStringOrNull(), p["requestId"].asStringOrNull())
        "permission.received" -> ServerEvent.PermissionReceived(p["requestId"]!!.jsonPrimitive.content)
        "message.receipt" -> ServerEvent.MessageReceipt(p["messageIds"]!!.jsonArray.map { it.jsonPrimitive.content }, p["state"]!!.jsonPrimitive.content)
        "status.changed" -> ServerEvent.StatusChanged(p["text"].asStringOrNull())
        "pickle.ready" -> ServerEvent.PickleReady(id)
        "push" -> ServerEvent.Push((p["data"] as JsonObject).mapValues { it.value.jsonPrimitive.content })
        "card.created" -> ServerEvent.CardCreated(
            id,
            p["cardId"]!!.jsonPrimitive.content,
            p["messageId"]!!.jsonPrimitive.content,
            p["bundleRef"]!!.jsonPrimitive.content,
            p["state"] ?: JsonNull,
        )
        "card.patch" -> ServerEvent.CardPatch(id, p["cardId"]!!.jsonPrimitive.content, p["ops"] as? JsonArray ?: JsonArray(emptyList()))
        "artifact.created" -> ServerEvent.ArtifactCreated(id, p["artifact"] as? JsonObject ?: JsonObject(emptyMap()))
        "artifact.deleted" -> ServerEvent.ArtifactDeleted(id, p["artifactId"]!!.jsonPrimitive.content)
        "device.request" -> ServerEvent.DeviceRequest(
            id,
            p["requestId"]!!.jsonPrimitive.content,
            p["deviceId"]!!.jsonPrimitive.content,
            p["kind"]!!.jsonPrimitive.content,
            p["params"] as? JsonObject ?: JsonObject(emptyMap()),
        )
        "autonomy.changed" -> ServerEvent.AutonomyChanged(id, p["autonomy"]!!.jsonPrimitive.content)
        "messages.rewound" -> ServerEvent.MessagesRewound(id, p["fromSeq"]!!.jsonPrimitive.long)
        "contacts.changed" -> ServerEvent.ContactsChanged(id)
        "transfer.changed" -> ServerEvent.TransferChanged(TransferChange(p["requestId"]!!.jsonPrimitive.content, p["state"]!!.jsonPrimitive.content))
        "pc.status" -> ServerEvent.PcStatus(id)
        "peer.changed" -> ServerEvent.PeerChanged(id, p["errandId"]!!.jsonPrimitive.content)
        "connection.updated", "connection.failed", "schedule.updated", "memory.updated", "call.changed", "phone.changed", "phone.line", "pickle.look", "mcp.changed", "usage.changed" -> ServerEvent.Proactive(id, type, p)
        else -> ServerEvent.Unknown(id, type)
    }
} catch (_: Exception) {
    null
}

private fun JsonElement?.asStringOrNull(): String? = (this as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull


/** 받아쓴 글의 자리(UTF-16). `end` 는 다음 자리다. */
data class DictatedSpan(val start: Int, val end: Int)

/** 앱 → 서버. */
object ClientMessages {
    /** `attachments` 가 있으면 `text` 는 빈 글이어도 된다. `dictated` 는 받아쓴 구간이다. [serverBrowser] 면 로그인을 서버 브라우저에서 할 수 있다고 알린다. */
    fun send(clientId: String, text: String, attachments: List<String> = emptyList(), dictated: List<DictatedSpan> = emptyList(), replyTo: String? = null, serverBrowser: Boolean = false): String {
        val files = if (attachments.isEmpty()) "" else ""","attachments":${JsonArray(attachments.map(::JsonPrimitive))}"""
        val spans = if (dictated.isEmpty()) "" else dictated.joinToString(",", ""","dictated":[""", "]") { """{"start":${it.start},"end":${it.end}}""" }
        val reply = if (replyTo == null) "" else ""","replyTo":${JsonPrimitive(replyTo)}"""
        val browser = if (serverBrowser) ""","browser":"server"""" else ""
        return """{"type":"message.send","payload":{"clientId":${JsonPrimitive(clientId)},"text":${JsonPrimitive(text)}$files$spans$reply$browser}}"""
    }

    fun answer(requestId: String, optionId: String): String =
        """{"type":"permission.answer","payload":{"requestId":${JsonPrimitive(requestId)},"optionId":${JsonPrimitive(optionId)}}}"""

    fun choose(messageId: String, choiceId: String): String =
        """{"type":"choice.select","payload":{"messageId":${JsonPrimitive(messageId)},"choiceId":${JsonPrimitive(choiceId)}}}"""
}

/** 자율 수준 3택 같은 선택 카드 본문(`kind: choice`). */
data class ChoiceOption(val id: String, val title: String, val description: String)

data class ChoiceCard(val text: String, val options: List<ChoiceOption>, val selected: String?)

fun WireMessage.choiceCard(): ChoiceCard? {
    if (kind != "choice") return null
    val options = (body["options"] as? JsonArray)?.mapNotNull { e ->
        val o = e as? JsonObject ?: return@mapNotNull null
        ChoiceOption(
            o["id"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null,
            o["title"]?.jsonPrimitive?.contentOrNull.orEmpty(),
            o["description"]?.jsonPrimitive?.contentOrNull.orEmpty(),
        )
    }.orEmpty()
    return ChoiceCard(body["text"]?.jsonPrimitive?.contentOrNull.orEmpty(), options, body["selected"]?.jsonPrimitive?.contentOrNull)
}

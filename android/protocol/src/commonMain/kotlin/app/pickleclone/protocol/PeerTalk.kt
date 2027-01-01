package app.pickleclone.protocol

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject

// 피클끼리 대화의 API 꼴(명세 05 §11, `server/packages/protocol/src/peer.ts`).

@Serializable
data class PeerRow(val label: String, val value: String)

@Serializable
data class PeerMessage(val mine: Boolean, val text: String, val at: String = "", val n: Int? = null)

@Serializable
data class PeerQuestion(val id: String, val question: String, val expiresAt: String = "")

@Serializable
data class PeerProposal(
    val id: String,
    val version: Int,
    /** `appointment`·`action`. */
    val kind: String,
    val rows: List<PeerRow> = emptyList(),
    /** `approve`·`reject`. 아직이면 null. */
    val myAnswer: String? = null,
    /** `open`·`agreed`·`rejected`·`void`·`expired`·`cancelled`. */
    val status: String,
    val cancellable: Boolean = false,
)

@Serializable
data class PeerErrand(
    val id: String,
    val firstLine: String = "",
    /** `held`·`active`·`waiting_owner`·`closed`. */
    val state: String,
    val closedReason: String? = null,
    /** 확정했던 약속을 취소했다. */
    val appointmentCancelled: Boolean = false,
    /** 끝난 용건의 결과 말(채팅 카드와 같다). 옛 서버면 null. */
    val outcomeText: String? = null,
    /** `ok`·`no`·`answered`·`waiting`·`fail`. */
    val outcomeKind: String? = null,
    val contactName: String,
    /** 상대가 내 연락처에 있으면 그 연락처. */
    val contactId: String? = null,
    val messages: List<PeerMessage> = emptyList(),
    val question: PeerQuestion? = null,
    val proposals: List<PeerProposal> = emptyList(),
    /** 내가 끝내면 상대에게 알림이 가는가. 끝난 용건이거나 옛 서버면 null. */
    val stopNotifies: Boolean? = null,
)

@Serializable
data class PeerInboxItem(val errandId: String, val name: String, val firstLine: String = "", val createdAt: String = "")

@Serializable
data class PeerInboxResponse(val items: List<PeerInboxItem>)

@Serializable
private data class ProposalAnswer(val version: Int, val approve: Boolean, val text: String? = null)

@Serializable
private data class ErrandRef(val errandId: String)

/** `text: null` 도 글자 그대로 보낸다(WireJson 은 null 칸을 뺀다). */
internal fun questionAnswerBody(text: String?): String = buildJsonObject { put("text", text?.let(::JsonPrimitive) ?: JsonNull) }.toString()

/** 피클끼리 대화 화면·카드가 쓰는 서버. 시험은 가짜를 끼운다. */
interface PeerTalk {
    /** 다시 받을 때. 값은 바뀐 용건 id, null 이면 무엇이든(연락처가 바뀌었거나 다시 붙었다). */
    val changes: Flow<String?> get() = emptyFlow()

    suspend fun errand(id: String): ApiResult<PeerErrand>

    suspend fun cancelErrand(id: String): ApiResult<Unit>

    suspend fun answerProposal(id: String, version: Int, approve: Boolean, text: String? = null): ApiResult<Unit>

    /** 확정한 약속 취소. */
    suspend fun cancelProposal(id: String): ApiResult<Unit>

    /** `text` 가 null 이면 「답하지 않기」. */
    suspend fun answerQuestion(id: String, text: String?): ApiResult<Unit>

    suspend fun inbox(): ApiResult<List<PeerInboxItem>>

    suspend fun addFromInbox(errandId: String): ApiResult<Unit>

    suspend fun blockFromInbox(errandId: String): ApiResult<Unit>
}

class ServerPeerTalk(private val api: PickleApi, private val sessions: SessionManager, chat: ChatEngine) : PeerTalk {
    override val changes: Flow<String?> = merge(
        chat.peerChanged,
        chat.contactsChanged.map { null },
        chat.events.filter { it == ChatEvent.Connected }.map { null },
    )

    private suspend fun <T> get(path: String, parse: (String) -> T): ApiResult<T> =
        sessions.authorized { api.get(path, it, parse) }

    private suspend fun post(path: String, body: String = "{}"): ApiResult<Unit> =
        sessions.authorized { api.post(path, body, it) { } }

    override suspend fun errand(id: String) = get("v1/peer/errands/$id") { WireJson.decodeFromString<PeerErrand>(it) }

    override suspend fun cancelErrand(id: String) = post("v1/peer/errands/$id/cancel")

    override suspend fun answerProposal(id: String, version: Int, approve: Boolean, text: String?) =
        post("v1/peer/proposals/$id/answer", WireJson.encodeToString(ProposalAnswer(version, approve, text)))

    override suspend fun cancelProposal(id: String) = post("v1/peer/proposals/$id/cancel")

    override suspend fun answerQuestion(id: String, text: String?) = post("v1/peer/questions/$id/answer", questionAnswerBody(text))

    override suspend fun inbox() = get("v1/peer/inbox") { WireJson.decodeFromString<PeerInboxResponse>(it).items }

    override suspend fun addFromInbox(errandId: String) = post("v1/contacts", WireJson.encodeToString(ErrandRef(errandId)))

    override suspend fun blockFromInbox(errandId: String) = post("v1/blocks", WireJson.encodeToString(ErrandRef(errandId)))
}

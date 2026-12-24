package kr.co.sandcorp.pickle.protocol

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException

// 타입은 서버의 `packages/protocol/src/peer.ts` 를 따른다(명세 05 §11).

@Serializable
data class ContactIdResponse(val contactId: String)

/** 만들 때 한 번만 내려온다. */
@Serializable
data class CreatedInviteLink(val id: String, val url: String, val expiresAt: String)

/** [status] 는 `active`·`used`·`expired`·`revoked`. */
@Serializable
data class InviteLink(val id: String, val status: String, val expiresAt: String)

@Serializable
data class InviteLinks(val items: List<InviteLink>, val remaining: Int, val blockedReason: String? = null)

@Serializable
data class ContactLookup(val pickleName: String, val ownerName: String)

@Serializable
data class Contact(val id: String, val alias: String, val level: String, val note: String = "", val muted: Boolean = false)

@Serializable
data class Contacts(val contacts: List<Contact>, val inboxCount: Int = 0)

@Serializable
data class BlockedPerson(val id: String, val name: String)

@Serializable
data class ErrandSummary(
    val id: String,
    val firstLine: String,
    val state: String,
    val closedReason: String? = null,
    /** 확정했던 약속을 취소했다. */
    val appointmentCancelled: Boolean = false,
    /** 끝난 용건의 결과 말(채팅 카드와 같다). 옛 서버면 null. */
    val outcomeText: String? = null,
    /** `ok`·`no`·`answered`·`waiting`·`fail`. */
    val outcomeKind: String? = null,
)

@Serializable
data class ErrandProposal(
    val kind: String,
    val cancellable: Boolean = false,
    val version: Int = 0,
    val rows: List<PeerRow> = emptyList(),
)

@Serializable
data class ErrandProposals(val proposals: List<ErrandProposal> = emptyList())

@Serializable
data class Fact(val id: String, val text: String, val category: String, val minLevel: String)

@Serializable
data class NeverItem(val id: String, val text: String)

/** 연락처·차단·말하지 않는 것·피클이 아는 것. 화면은 이 자리만 본다. */
interface ContactsService {
    suspend fun myId(): ApiResult<String>
    suspend fun rotateId(): ApiResult<String>
    suspend fun createInviteLink(): ApiResult<CreatedInviteLink>
    suspend fun inviteLinks(): ApiResult<InviteLinks>
    suspend fun revokeInviteLink(id: String): ApiResult<Unit>
    suspend fun lookup(contactId: String): ApiResult<ContactLookup>
    suspend fun contacts(): ApiResult<Contacts>
    suspend fun add(contactId: String): ApiResult<Unit>

    /** 준 값만 바꾼다. */
    suspend fun update(id: String, level: String? = null, note: String? = null, alias: String? = null, muted: Boolean? = null): ApiResult<Unit>
    suspend fun delete(id: String): ApiResult<Unit>
    suspend fun block(contact: String): ApiResult<Unit>
    suspend fun blocks(): ApiResult<List<BlockedPerson>>
    suspend fun unblock(id: String): ApiResult<Unit>
    suspend fun errands(contact: String): ApiResult<List<ErrandSummary>>
    suspend fun proposals(errandId: String): ApiResult<List<ErrandProposal>>
    suspend fun neverItems(): ApiResult<List<NeverItem>>
    suspend fun addNever(text: String): ApiResult<Unit>
    suspend fun deleteNever(id: String): ApiResult<Unit>
    suspend fun facts(): ApiResult<List<Fact>>
    suspend fun updateFact(id: String, text: String, category: String, minLevel: String): ApiResult<Unit>
    suspend fun deleteFact(id: String): ApiResult<Unit>
}

class ContactsApi(
    baseUrl: String,
    private val sessions: SessionManager,
    private val http: OkHttpClient = pickleHttpClient(),
) : ContactsService {
    private val base = baseUrl.toHttpUrl()
    private val jsonType = "application/json; charset=utf-8".toMediaType()

    override suspend fun myId() = get("v1/contact-id") { decode(ContactIdResponse.serializer(), it).contactId }

    override suspend fun rotateId() = call("POST", "v1/contact-id/rotate", JsonObject(emptyMap())) { decode(ContactIdResponse.serializer(), it).contactId }

    override suspend fun createInviteLink() =
        call("POST", "v1/invite-links", JsonObject(emptyMap())) { decode(CreatedInviteLink.serializer(), it) }

    override suspend fun inviteLinks() = get("v1/invite-links") { decode(InviteLinks.serializer(), it) }

    override suspend fun revokeInviteLink(id: String) = call("DELETE", "v1/invite-links/$id") { }

    override suspend fun lookup(contactId: String) =
        call("POST", "v1/contacts/lookup", body("contactId" to contactId)) { decode(ContactLookup.serializer(), it) }

    override suspend fun contacts() = get("v1/contacts") { decode(Contacts.serializer(), it) }

    override suspend fun add(contactId: String) = call("POST", "v1/contacts", body("contactId" to contactId)) { }

    override suspend fun update(id: String, level: String?, note: String?, alias: String?, muted: Boolean?) =
        call("PATCH", "v1/contacts/$id", body("level" to level, "note" to note, "alias" to alias, "muted" to muted)) { }

    override suspend fun delete(id: String) = call("DELETE", "v1/contacts/$id") { }

    override suspend fun block(contact: String) = call("POST", "v1/blocks", body("contact" to contact)) { }

    override suspend fun blocks() = get("v1/blocks") { list(BlockedPerson.serializer(), it) }

    override suspend fun unblock(id: String) = call("DELETE", "v1/blocks/$id") { }

    override suspend fun errands(contact: String) = get("v1/contacts/$contact/errands") { list(ErrandSummary.serializer(), it) }

    override suspend fun proposals(errandId: String) =
        get("v1/peer/errands/$errandId") { decode(ErrandProposals.serializer(), it).proposals }

    override suspend fun neverItems() = get("v1/peer/never") { list(NeverItem.serializer(), it) }

    override suspend fun addNever(text: String) = call("POST", "v1/peer/never", body("text" to text)) { }

    override suspend fun deleteNever(id: String) = call("DELETE", "v1/peer/never/$id") { }

    override suspend fun facts() = get("v1/facts") { list(Fact.serializer(), it) }

    override suspend fun updateFact(id: String, text: String, category: String, minLevel: String) =
        call("PATCH", "v1/facts/$id", body("text" to text, "category" to category, "minLevel" to minLevel)) { }

    override suspend fun deleteFact(id: String) = call("DELETE", "v1/facts/$id") { }

    private fun <T> decode(s: DeserializationStrategy<T>, text: String): T = WireJson.decodeFromString(s, text)

    /** 목록 응답. `{facts: [...]}` 처럼 이름 하나에 싸였거나 배열 그대로다. */
    private fun <T> list(s: kotlinx.serialization.KSerializer<T>, text: String): List<T> {
        val root = WireJson.parseToJsonElement(text)
        val array = root as? JsonArray ?: (root as? JsonObject)?.values?.filterIsInstance<JsonArray>()?.singleOrNull()
            ?: throw kotlinx.serialization.SerializationException("목록이 아니다")
        return WireJson.decodeFromJsonElement(ListSerializer(s), array)
    }

    private fun body(vararg fields: Pair<String, Any?>): JsonObject = JsonObject(
        fields.filter { it.second != null }.associate { (k, v) ->
            k to when (v) {
                is Boolean -> JsonPrimitive(v)
                is String -> JsonPrimitive(v)
                else -> JsonNull as JsonElement
            }
        },
    )

    private suspend fun <T> get(path: String, parse: (String) -> T) = call("GET", path, null, parse)

    private suspend fun <T> call(method: String, path: String, json: JsonObject? = null, parse: (String) -> T): ApiResult<T> =
        sessions.authorized { token ->
            withContext(Dispatchers.IO) {
                val request = Request.Builder()
                    .url(base.newBuilder().addPathSegments(path).build())
                    .header("Authorization", "Bearer $token")
                    .method(method, json?.toString()?.toRequestBody(jsonType))
                    .build()
                try {
                    http.newCall(request).execute().use { res ->
                        val text = res.body.string()
                        if (res.isSuccessful) {
                            ApiResult.Ok(parse(text))
                        } else {
                            ApiResult.Failure(res.code, runCatching { WireJson.decodeFromString<ErrorEnvelope>(text).error }.getOrNull())
                        }
                    }
                } catch (e: IOException) {
                    ApiResult.NetworkError(e)
                } catch (e: IllegalArgumentException) {
                    ApiResult.NetworkError(e) // SerializationException 포함
                }
            }
        }
}

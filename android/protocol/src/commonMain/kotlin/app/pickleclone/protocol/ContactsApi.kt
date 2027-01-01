package app.pickleclone.protocol

import io.ktor.http.appendPathSegments
import io.ktor.http.Url
import io.ktor.http.URLBuilder
import io.ktor.http.HttpMethod
import io.ktor.client.request.url
import io.ktor.client.HttpClient
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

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
data class ContactLookup(val pickleName: String, val ownerName: String, val look: PickleLook? = null)

/** 연락처에 이어진 주소록 항목(명세 17 §7). 여러 항목은 번호를 합친 하나다. */
@Serializable
data class LinkedPhonebook(val name: String, val numbers: List<PhonebookNumber> = emptyList(), val entryIds: List<String> = emptyList())

@Serializable
data class Contact(
    val id: String,
    val alias: String,
    val level: String,
    val note: String = "",
    val muted: Boolean = false,
    val fromPhonebook: Boolean = false,
    val phonebook: LinkedPhonebook? = null,
    val look: PickleLook? = null,
    /** 친구가 아직 아니다: `pending`(보낸 요청을 기다리는 중)·`none`. 친구면 null. */
    val friend: String? = null,
) {
    /** 화면에 보이는 이름. */
    val shownName: String get() = phonebook?.name ?: alias
}

/** 확인받는 연결(명세 17 §5). [kind] 는 `other_account`·`seen_before`. */
@Serializable
data class PhonebookAsk(val id: String, val name: String, val kind: String)

/** 받은 친구 요청(명세 21 §6). */
@Serializable
data class FriendRequest(val id: String, val name: String, val look: PickleLook? = null)

@Serializable
data class FriendRequests(val items: List<FriendRequest> = emptyList())

/** 친구의 생일(명세 21 §16.16). */
@Serializable
data class FriendBirthday(val contactId: String, val name: String, val month: Int, val day: Int)

@Serializable
data class FriendBirthdays(val items: List<FriendBirthday> = emptyList())

/** 추천 친구. [mutual] 은 함께 아는 친구의 수. */
@Serializable
data class FriendSuggestion(val id: String, val name: String, val mutual: Int = 1, val look: PickleLook? = null)

@Serializable
data class FriendSuggestions(val items: List<FriendSuggestion> = emptyList())

@Serializable
data class Contacts(val contacts: List<Contact>, val inboxCount: Int = 0, val asks: List<PhonebookAsk> = emptyList())

/** 새 연락처의 기본 공개 범위(명세 16 §8). */
@Serializable
data class SharingDefaults(
    val invite: String,
    val phonebook: String? = null,
    /** 「추천에 나 보이기」. 미성년·생년월일 없는 계정과 옛 서버에는 없다. */
    val suggestMe: Boolean? = null,
    /** 「생일을 친구에게 보이기」. 생년월일 없는 계정과 옛 서버에는 없다. */
    val birthdayVisible: Boolean? = null,
    val needsBirthDate: Boolean = false,
)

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

// 그룹과 추가 대화는 서버의 `packages/protocol/src/groups.ts` 를 따른다(명세 16 §9).

@Serializable
data class ContactGroup(val id: String, val name: String, val contactIds: List<String> = emptyList())

@Serializable
data class ContactGroups(val groups: List<ContactGroup> = emptyList())

/** 용건(`peer`) 또는 전화 기록(`phone`) 하나. 걸어 온 전화([inbound])는 지우기만 한다. */
@Serializable
data class Conversation(
    val kind: String,
    val id: String,
    val name: String,
    val title: String = "",
    val at: String,
    val archived: Boolean = false,
    /** 진행 중이면 지우지 못한다. */
    val active: Boolean = false,
    val inbound: Boolean = false,
    /** 전화가 끝난 모양: `done`·`no_answer`·`declined`·`failed`·`cancelled`. */
    val outcome: String? = null,
)

@Serializable
data class Conversations(val items: List<Conversation> = emptyList(), val next: String? = null)

/** 연락처 그룹과 추가 대화. 화면은 이 자리만 본다. */
interface ContactTalks {
    suspend fun groups(): ApiResult<List<ContactGroup>>
    suspend fun createGroup(name: String): ApiResult<ContactGroup>

    /** 준 값만 바꾼다. [contactIds] 는 사람 전체를 갈아 끼운다. */
    suspend fun updateGroup(id: String, name: String? = null, contactIds: List<String>? = null): ApiResult<Unit>
    suspend fun deleteGroup(id: String): ApiResult<Unit>

    /** 추가하면서 공개 범위와 그룹을 함께 정한다. */
    suspend fun addContact(contactId: String, level: String, groupIds: List<String>): ApiResult<Unit>
    suspend fun conversations(archived: Boolean, before: String? = null): ApiResult<Conversations>

    /** [title] 이 비면 처음 이름으로 돌아간다. */
    suspend fun renameConversation(item: Conversation, title: String): ApiResult<Unit>
    suspend fun archiveConversation(item: Conversation, archived: Boolean): ApiResult<Unit>
    suspend fun deleteConversation(item: Conversation): ApiResult<Unit>
}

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
    /** [contactId] 가 있으면 그 사람에게만 말하지 않는다. */
    suspend fun addNever(text: String, contactId: String? = null): ApiResult<Unit>

    /** 그 사람에게만 말하지 않는 것. 옛 서버는 404 다. */
    suspend fun contactNever(contactId: String): ApiResult<List<NeverItem>>
    suspend fun deleteNever(id: String): ApiResult<Unit>
    suspend fun facts(): ApiResult<List<Fact>>
    suspend fun updateFact(id: String, text: String, category: String, minLevel: String): ApiResult<Unit>

    /** 여러 연락처를 한 단계로 옮긴다. */
    suspend fun move(ids: List<String>, level: String): ApiResult<Unit>
    suspend fun sharingDefaults(): ApiResult<SharingDefaults>
    suspend fun setInviteLevel(level: String): ApiResult<SharingDefaults>

    /** 「주소록에서 온 사람」의 기본 공개 범위. */
    suspend fun setPhonebookLevel(level: String): ApiResult<SharingDefaults>

    suspend fun setSuggestMe(on: Boolean): ApiResult<SharingDefaults>
    suspend fun setBirthdayVisible(on: Boolean): ApiResult<SharingDefaults>

    /** 「이 사람이 아니에요」: 연락처만 지우고 주소록의 번호는 남긴다. */
    suspend fun unlink(id: String): ApiResult<Unit>
    suspend fun answerAsk(id: String, accept: Boolean): ApiResult<Unit>

    /** 옛 서버는 404 다. */
    suspend fun friendRequests(): ApiResult<List<FriendRequest>>
    /** 수락했으면 새 연락처를 준다. */
    suspend fun answerFriendRequest(id: String, accept: Boolean): ApiResult<Contact?>

    /** 연락처에 있지만 친구가 아닌 상대에게 다시 요청한다. */
    suspend fun requestFriend(id: String): ApiResult<Unit>
    suspend fun birthdays(): ApiResult<List<FriendBirthday>>
    suspend fun suggestions(): ApiResult<List<FriendSuggestion>>
    suspend fun addSuggestion(id: String): ApiResult<Unit>
    suspend fun dismissSuggestion(id: String): ApiResult<Unit>
    suspend fun deleteFact(id: String): ApiResult<Unit>
}

class ContactsApi(
    baseUrl: String,
    private val sessions: SessionManager,
    private val http: HttpClient = pickleHttpClient(),
) : ContactsService, ContactTalks {
    private val base = Url(baseUrl)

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

    override suspend fun move(ids: List<String>, level: String) =
        call("PATCH", "v1/contacts/levels", body("ids" to ids, "level" to level)) { }

    override suspend fun sharingDefaults() = get("v1/contacts/defaults") { decode(SharingDefaults.serializer(), it) }

    override suspend fun setInviteLevel(level: String) =
        call("PATCH", "v1/contacts/defaults", body("invite" to level)) { decode(SharingDefaults.serializer(), it) }

    override suspend fun setPhonebookLevel(level: String) =
        call("PATCH", "v1/contacts/defaults", body("phonebook" to level)) { decode(SharingDefaults.serializer(), it) }

    override suspend fun setSuggestMe(on: Boolean) =
        call("PATCH", "v1/contacts/defaults", body("suggestMe" to on)) { decode(SharingDefaults.serializer(), it) }

    override suspend fun setBirthdayVisible(on: Boolean) =
        call("PATCH", "v1/contacts/defaults", body("birthdayVisible" to on)) { decode(SharingDefaults.serializer(), it) }

    override suspend fun unlink(id: String) = call("POST", "v1/contacts/$id/unlink", JsonObject(emptyMap())) { }

    override suspend fun answerAsk(id: String, accept: Boolean) = call("POST", "v1/phonebook/links/$id", body("accept" to accept)) { }

    override suspend fun friendRequests() = get("v1/friend-requests") { decode(FriendRequests.serializer(), it).items }

    override suspend fun answerFriendRequest(id: String, accept: Boolean): ApiResult<Contact?> =
        call("POST", "v1/friend-requests/$id/${if (accept) "accept" else "decline"}", JsonObject(emptyMap())) { if (accept) decode(Contact.serializer(), it) else null }

    override suspend fun requestFriend(id: String) = call("POST", "v1/contacts/$id/request", JsonObject(emptyMap())) { }

    override suspend fun birthdays() = get("v1/friends/birthdays") { decode(FriendBirthdays.serializer(), it).items }

    override suspend fun suggestions() = get("v1/friends/suggestions") { decode(FriendSuggestions.serializer(), it).items }

    override suspend fun addSuggestion(id: String) = call("POST", "v1/friends/suggestions/$id/add", JsonObject(emptyMap())) { }

    override suspend fun dismissSuggestion(id: String) = call("DELETE", "v1/friends/suggestions/$id") { }

    override suspend fun block(contact: String) = call("POST", "v1/blocks", body("contact" to contact)) { }

    override suspend fun blocks() = get("v1/blocks") { list(BlockedPerson.serializer(), it) }

    override suspend fun unblock(id: String) = call("DELETE", "v1/blocks/$id") { }

    override suspend fun errands(contact: String) = get("v1/contacts/$contact/errands") { list(ErrandSummary.serializer(), it) }

    override suspend fun proposals(errandId: String) =
        get("v1/peer/errands/$errandId") { decode(ErrandProposals.serializer(), it).proposals }

    override suspend fun neverItems() = get("v1/peer/never") { list(NeverItem.serializer(), it) }

    override suspend fun addNever(text: String, contactId: String?) =
        call("POST", "v1/peer/never", body("text" to text, "contactId" to contactId)) { }

    override suspend fun contactNever(contactId: String) = get("v1/contacts/$contactId/never") { list(NeverItem.serializer(), it) }

    override suspend fun deleteNever(id: String) = call("DELETE", "v1/peer/never/$id") { }

    override suspend fun facts() = get("v1/facts") { list(Fact.serializer(), it) }

    override suspend fun updateFact(id: String, text: String, category: String, minLevel: String) =
        call("PATCH", "v1/facts/$id", body("text" to text, "category" to category, "minLevel" to minLevel, "chosen" to true)) { }

    override suspend fun deleteFact(id: String) = call("DELETE", "v1/facts/$id") { }

    override suspend fun groups() = get("v1/groups") { decode(ContactGroups.serializer(), it).groups }

    override suspend fun createGroup(name: String) = call("POST", "v1/groups", body("name" to name)) { decode(ContactGroup.serializer(), it) }

    override suspend fun updateGroup(id: String, name: String?, contactIds: List<String>?) = call(
        "PATCH",
        "v1/groups/$id",
        JsonObject(listOfNotNull(name?.let { "name" to JsonPrimitive(it) }, contactIds?.let { ids -> "contactIds" to JsonArray(ids.map(::JsonPrimitive)) }).toMap()),
    ) { }

    override suspend fun deleteGroup(id: String) = call("DELETE", "v1/groups/$id") { }

    override suspend fun addContact(contactId: String, level: String, groupIds: List<String>) = call(
        "POST",
        "v1/contacts",
        JsonObject(mapOf("contactId" to JsonPrimitive(contactId), "level" to JsonPrimitive(level), "groupIds" to JsonArray(groupIds.map(::JsonPrimitive)))),
    ) { }

    override suspend fun conversations(archived: Boolean, before: String?) =
        call("GET", "v1/conversations", query = listOfNotNull("archived" to "$archived", before?.let { "before" to it })) { decode(Conversations.serializer(), it) }

    override suspend fun renameConversation(item: Conversation, title: String) =
        call("PATCH", item.path(), body("title" to title)) { }

    override suspend fun archiveConversation(item: Conversation, archived: Boolean) =
        call("PATCH", item.path(), body("archived" to archived)) { }

    override suspend fun deleteConversation(item: Conversation) =
        call("DELETE", if (item.inbound) "v1/phone-inbound/${item.id}" else item.path()) { }

    /** 전화 기록은 전화의 길이, 용건은 추가 대화의 길이 받는다. */
    private fun Conversation.path() = if (kind == "phone") "v1/phone-calls/$id" else "v1/conversations/$id"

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
                is List<*> -> JsonArray(v.map { JsonPrimitive(it as String) })
                else -> JsonNull as JsonElement
            }
        },
    )

    private suspend fun <T> get(path: String, parse: (String) -> T) = call("GET", path, parse = parse)

    private suspend fun <T> call(method: String, path: String, json: JsonObject? = null, query: List<Pair<String, String>> = emptyList(), parse: (String) -> T): ApiResult<T> =
        sessions.authorized { token ->
            try {
                http.apiRequest({
                    this.method = HttpMethod.parse(method)
                    url(URLBuilder(base).appendPathSegments(path.split('/')).apply { query.forEach { (k, v) -> parameters.append(k, v) } }.build())
                    bearer(token)
                    json?.let { jsonBody(it.toString()) }
                }) { it.toResult(parse) }
            } catch (e: IllegalArgumentException) {
                ApiResult.NetworkError(e) // 읽지 못하는 값
            }
        }
}

package app.pickleclone.protocol

import io.ktor.http.HttpMethod
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

// 지난 대화 검색과 말풍선 앞뒤 읽기(명세 16 §4). 모양은 `server/packages/protocol/src/search.ts`.

/** `kind` 는 `chat`·`peer`·`phone`. 그 종류에 없는 값은 null. */
@Serializable
data class SearchHit(
    val kind: String,
    val at: String,
    /** 찾은 낱말 앞뒤 한 줄. */
    val snippet: String,
    /** chat: `me`·`pickle`, peer: `me`·`peer`, phone: `pickle`·`other`. */
    val from: String? = null,
    val seq: Long? = null,
    val errandId: String? = null,
    val contactName: String? = null,
    val phoneCallId: String? = null,
    val name: String? = null,
    /** peer: 용건 안의 말 번호. 용건 제목에서 찾았으면 없다. */
    val n: Int? = null,
    /** phone: 통화 안의 말 번호. */
    val line: Int? = null,
)

@Serializable
data class SearchPage(val results: List<SearchHit>, val next: String? = null)

/** 대화가 있는 날(`YYYY-MM-DD`). */
@Serializable
data class SearchDays(val days: List<String>)

@Serializable
data class SearchDay(
    /** 기본 채팅에서 갈 말풍선. */
    val seq: Long? = null,
    val peer: List<SearchHit> = emptyList(),
    val phone: List<SearchHit> = emptyList(),
)

@Serializable
data class MessageWindowResponse(
    val messages: List<WireMessage>,
    val hasOlder: Boolean,
    val hasNewer: Boolean,
    val openCards: List<OpenCard> = emptyList(),
)

interface ChatSearch {
    suspend fun search(query: String, cursor: String?): ApiResult<SearchPage>

    suspend fun searchDays(month: String): ApiResult<SearchDays>

    suspend fun searchDay(date: String): ApiResult<SearchDay>
}

@Serializable
private data class SearchBody(val q: String, val cursor: String? = null)

suspend fun PickleApi.search(accessToken: String, query: String, cursor: String?): ApiResult<SearchPage> =
    post("v1/search", WireJson.encodeToString(SearchBody(query, cursor)), accessToken) { WireJson.decodeFromString<SearchPage>(it) }

suspend fun PickleApi.searchDays(accessToken: String, month: String): ApiResult<SearchDays> =
    call(HttpMethod.Get, endpoint("v1/search/days", query = mapOf("month" to month)), accessToken) { WireJson.decodeFromString<SearchDays>(it) }

suspend fun PickleApi.searchDay(accessToken: String, date: String): ApiResult<SearchDay> =
    get("v1/search/days/$date", accessToken) { WireJson.decodeFromString<SearchDay>(it) }

private suspend fun PickleApi.messageWindow(accessToken: String, query: Map<String, String>): ApiResult<MessageWindowResponse> =
    call(HttpMethod.Get, endpoint("v1/messages", query = query), accessToken) { WireJson.decodeFromString<MessageWindowResponse>(it) }

suspend fun PickleApi.messagesAround(accessToken: String, seq: Long): ApiResult<MessageWindowResponse> =
    messageWindow(accessToken, mapOf("around" to seq.toString()))

suspend fun PickleApi.messagesAfter(accessToken: String, seq: Long, limit: Int): ApiResult<MessageWindowResponse> =
    messageWindow(accessToken, mapOf("after" to seq.toString(), "limit" to limit.toString()))

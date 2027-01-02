package app.pickleclone.protocol

import io.ktor.http.HttpMethod
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

// 타입은 서버의 `packages/protocol/src/tasks.ts` 를 따른다(명세 16 §5).

/** 내역을 연 작업. [status] 는 `queued`·`running`·`waiting`·`cancelling`·`done`·`failed`·`cancelled`. */
@Serializable
data class TaskDetail(
    val id: String,
    val title: String,
    val status: String,
    val createdAt: String,
    val finishedAt: String? = null,
    val origin: TaskOrigin? = null,
    val steps: List<TaskStep> = emptyList(),
    /** 결과 말풍선이 가리키는 작업 카드. 없으면 갈 곳이 없다. */
    val resultCardId: String? = null,
    val files: List<TaskFile> = emptyList(),
    val reason: String? = null,
    /** 취소해도 이어지는 전화가 있다. */
    val keepsCall: Boolean = false,
    /** 지금 브라우저 화면을 열어 볼 수 있다. */
    val browserView: Boolean = false,
)

/** [kind] 는 `schedule`·`automation`·`peer`. */
@Serializable
data class TaskOrigin(val kind: String, val name: String)

@Serializable
data class TaskStep(val label: String, val at: String? = null)

@Serializable
data class TaskFile(val id: String, val name: String)

/** 「한 일」의 한 줄. [kind] 가 `phone` 이면 [status] 는 전화 상태다. */
@Serializable
data class HistoryItem(val kind: String, val id: String, val title: String, val status: String, val at: String, val resultLabel: String? = null)

@Serializable
data class HistoryPage(val items: List<HistoryItem>, val next: String? = null)

@Serializable
private data class CardTaskId(val taskId: String)

@Serializable
private data class CardStateOnly(val state: JsonElement)

/** 작업 카드의 지금 상태. */
suspend fun PickleApi.cardState(accessToken: String, cardId: String): ApiResult<JsonElement> =
    get("v1/cards/$cardId", accessToken) { WireJson.decodeFromString<CardStateOnly>(it).state }

suspend fun PickleApi.history(accessToken: String, before: String? = null): ApiResult<HistoryPage> =
    call(HttpMethod.Get, endpoint("v1/history", query = before?.let { mapOf("before" to it) }.orEmpty()), accessToken) { WireJson.decodeFromString<HistoryPage>(it) }

suspend fun PickleApi.task(accessToken: String, id: String): ApiResult<TaskDetail> =
    get("v1/tasks/$id", accessToken) { WireJson.decodeFromString<TaskDetail>(it) }

/** 작업 카드의 작업 id. */
suspend fun PickleApi.taskIdOfCard(accessToken: String, cardId: String): ApiResult<String> =
    get("v1/cards/$cardId", accessToken) { WireJson.decodeFromString<CardTaskId>(it).taskId }

/** 이미 끝나는 중이면 409. */
suspend fun PickleApi.cancelTask(accessToken: String, id: String): ApiResult<Unit> =
    post("v1/tasks/$id/cancel", "{}", accessToken) { }

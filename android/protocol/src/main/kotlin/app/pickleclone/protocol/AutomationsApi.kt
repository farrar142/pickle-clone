package app.pickleclone.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

// 타입은 서버의 `packages/protocol/src/automations.ts` 를 따른다(명세 11 §14).
// 서버가 값을 늘려도 읽히도록 상태·까닭·종류는 글 그대로 둔다.

/** 주기만. [every] 는 `weekdays`([time]) · `hours`([hours]). */
@Serializable
data class AutomationCycle(val every: String, val time: String? = null, val hours: Int? = null)

/** [triggerType] 은 `cycle`·`mail`·`calendar`·`web`, [action] 은 `notify`·`event_card`·`task`, [state] 는 `on`·`paused`·`ended`. */
@Serializable
data class Automation(
    val id: String,
    val title: String,
    val triggerType: String,
    val condition: String,
    val action: String,
    val instruction: String = "",
    val state: String,
    val pausedReason: String? = null,
    val waiting: String? = null,
    val checking: Boolean = false,
    val nextCheckAt: String? = null,
    val version: Int,
    val ringAtNight: Boolean = false,
    val cycle: AutomationCycle? = null,
    val below: Double? = null,
    val url: String? = null,
    /** 지켜보기만. 페이지 이름(「」 안), 없으면 주소의 뒷부분. */
    val page: String? = null,
)

/** [status] 는 작업 실행의 상태거나 신호의 상태(`new`·`delivered`·`held`·`skipped`). */
@Serializable
data class AutomationRun(val id: String, val at: String, val status: String, val startedAt: String? = null, val finishedAt: String? = null)

@Serializable
private data class AutomationsResponse(val automations: List<Automation>)

@Serializable
private data class AutomationRunsResponse(val runs: List<AutomationRun>)

/** 「예약한 작업」의 묶음. 끝난 것은 보이지 않는다(null). */
val Automation.group: ScheduleGroup?
    get() = when {
        state == "ended" -> null
        state == "paused" -> ScheduleGroup.Paused
        triggerType == "cycle" -> ScheduleGroup.Repeating
        else -> ScheduleGroup.Watching
    }

/** 할 일 글이 쓰이는 것: 작업의 지시, 주기 알림의 말. 그 밖에는 보이지도 고치지도 않는다. */
val Automation.usesInstruction: Boolean
    get() = action == "task" || triggerType == "cycle"

/** 로그인 카드의 단추를 낼 때: 로그인이나 본인 확인에서 멈췄다. */
val Automation.needsLogin: Boolean
    get() = state == "paused" && (pausedReason == "login" || pausedReason == "code")

/** 고치기 칸의 글로 주기를 만든다. 틀리면 null. 종류(`every`)는 바꾸지 않는다. */
fun draftCycle(every: String, time: String, hours: String): AutomationCycle? = when (every) {
    "weekdays" -> draftRule("daily", time, "", 0, "", null)?.let { AutomationCycle(every, time = it.time) }
    "hours" -> hours.trim().toIntOrNull()?.takeIf { it in 2..12 }?.let { AutomationCycle(every, hours = it) }
    else -> null
}

/** 값 칸. 쉼표는 뺀다. 0보다 큰 수가 아니면 null. */
fun draftBelow(text: String): Double? = text.replace(",", "").trim().toDoubleOrNull()?.takeIf { it > 0 && it.isFinite() }

/** 값을 칸에 적는 꼴. 소수점 아래가 없으면 빼고 지수 꼴을 쓰지 않는다. */
fun belowText(value: Double): String = value.toBigDecimal().stripTrailingZeros().toPlainString()

/** 서버가 아직 자동화를 모르면(404) [ApiResult.Failure.status] 가 404 다. */
suspend fun PickleApi.automations(accessToken: String): ApiResult<List<Automation>> =
    send(authorizedGet("v1/automations", accessToken)) { WireJson.decodeFromString<AutomationsResponse>(it).automations }

suspend fun PickleApi.automationRuns(accessToken: String, id: String): ApiResult<List<AutomationRun>> =
    send(authorizedGet("v1/automations/$id/runs", accessToken)) { WireJson.decodeFromString<AutomationRunsResponse>(it).runs }

/** 준 값만 바꾼다. [version] 이 다르면 409. */
suspend fun PickleApi.updateAutomation(
    accessToken: String,
    id: String,
    version: Int,
    state: String? = null,
    instruction: String? = null,
    ringAtNight: Boolean? = null,
    cycle: AutomationCycle? = null,
    below: Double? = null,
): ApiResult<Unit> {
    val body = JsonObject(
        buildMap {
            put("version", JsonPrimitive(version))
            state?.let { put("state", JsonPrimitive(it)) }
            instruction?.let { put("instruction", JsonPrimitive(it)) }
            ringAtNight?.let { put("ringAtNight", JsonPrimitive(it)) }
            cycle?.let { c ->
                put("cycle", JsonObject(if (c.every == "hours") mapOf("hours" to JsonPrimitive(c.hours)) else mapOf("time" to JsonPrimitive(c.time))))
            }
            // 정수는 정수로 보낸다.
            below?.let { put("below", JsonPrimitive(belowText(it).toBigDecimal())) }
        },
    ).toString()
    return send(automationRequest(accessToken, id).patch(body.toRequestBody("application/json; charset=utf-8".toMediaType())).build()) { }
}

suspend fun PickleApi.deleteAutomation(accessToken: String, id: String): ApiResult<Unit> =
    send(automationRequest(accessToken, id).delete().build()) { }

/** 로그인 카드의 「이어서 로그인」. */
suspend fun PickleApi.automationLogin(accessToken: String, id: String): ApiResult<Unit> =
    send(post("v1/automations/$id/login", "{}", accessToken)) { }

/** 채팅을 화면에 띄웠다. 밤에 모은 알림을 다시 보내지 않게 한다(명세 11 §11). */
suspend fun PickleApi.chatSeen(accessToken: String): ApiResult<Unit> =
    send(post("v1/chat/seen", "{}", accessToken)) { }

private fun PickleApi.automationRequest(accessToken: String, id: String): Request.Builder =
    Request.Builder()
        .url(baseUrl.newBuilder().addPathSegments("v1/automations").addPathSegment(id).build())
        .header("Authorization", "Bearer $accessToken")

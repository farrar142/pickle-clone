package app.pickleclone.protocol

import io.ktor.http.HttpMethod
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.datetime.LocalDate

// 타입은 서버의 `packages/protocol/src/schedules.ts`·`scheduleRule.ts` 를 따른다(명세 06 §11).

/** 브리핑에 담을 것. */
@Serializable
data class BriefingInclude(val mail: Boolean = true, val calendar: Boolean = true, val decisions: Boolean = true, val weather: Boolean = true)

/** [every] 는 `once`·`daily`·`weekly`·`monthly`. [weekday] 는 일요일이 0. */
@Serializable
data class ScheduleRule(
    val every: String,
    val time: String,
    val date: String? = null,
    val weekday: Int? = null,
    val day: Int? = null,
    val include: BriefingInclude? = null,
)

/** [kind] 는 `task`·`briefing`·`check_reply`·`reminder`, [state] 는 `on`·`paused`·`ended`. */
@Serializable
data class Schedule(
    val id: String,
    val kind: String,
    val madeBy: String,
    val title: String,
    val instruction: String = "",
    val rule: ScheduleRule,
    val nextAt: String? = null,
    val state: String,
    val version: Int,
    /** 브리핑만: 오늘 것은 이미 보냈다. */
    val sentToday: Boolean = false,
    /** 서버가 멈춘 까닭. 사용자가 멈춘 것에는 없다. */
    val pausedReason: String? = null,
)

@Serializable
data class ScheduleRun(val id: String, val status: String, val scheduledAt: String? = null, val startedAt: String? = null, val finishedAt: String? = null)

@Serializable
private data class SchedulesResponse(val schedules: List<Schedule>, val disabled: Boolean = false)

@Serializable
private data class ScheduleRunsResponse(val runs: List<ScheduleRun>)

/** [Watching] 은 자동화만(메일·일정·웹). */
enum class ScheduleGroup { Once, Repeating, Watching, Paused }

val Schedule.group: ScheduleGroup
    get() = when {
        state == "paused" -> ScheduleGroup.Paused
        rule.every == "once" -> ScheduleGroup.Once
        else -> ScheduleGroup.Repeating
    }

/** 다음 실행까지 남은 시간. 1분이 안 되거나 지났으면 [Soon]. */
sealed interface Remaining {
    data object Soon : Remaining
    data class Minutes(val n: Long) : Remaining
    data class Hours(val n: Long) : Remaining
    data class Days(val n: Long) : Remaining
}

fun remaining(untilMillis: Long): Remaining {
    val minutes = untilMillis / 60_000
    return when {
        minutes < 1 -> Remaining.Soon
        minutes < 60 -> Remaining.Minutes(minutes)
        minutes < 24 * 60 -> Remaining.Hours(minutes / 60)
        else -> Remaining.Days(minutes / (24 * 60))
    }
}

/** 고치기 칸의 글로 규칙을 만든다. 틀린 칸이 있으면 null. */
fun draftRule(every: String, time: String, date: String, weekday: Int, day: String, include: BriefingInclude?): ScheduleRule? {
    val parts = Regex("""(\d{1,2}):(\d{2})""").matchEntire(time.trim()) ?: return null
    val (hour, minute) = parts.destructured
    if (hour.toInt() > 23 || minute.toInt() > 59) return null
    val at = "${hour.padStart(2, '0')}:$minute"
    return when (every) {
        "once" -> runCatching { LocalDate.parse(date.trim()) }.getOrNull()?.let { ScheduleRule(every, at, date = it.toString()) }
        "daily" -> ScheduleRule(every, at, include = include)
        "weekly" -> if (weekday in 0..6) ScheduleRule(every, at, weekday = weekday, include = include) else null
        "monthly" -> day.trim().toIntOrNull()?.takeIf { it in 1..31 }?.let { ScheduleRule(every, at, day = it) }
        else -> null
    }
}

suspend fun PickleApi.schedules(accessToken: String): ApiResult<List<Schedule>> =
    get("v1/schedules", accessToken) { WireJson.decodeFromString<SchedulesResponse>(it).schedules }

/** 서버의 예약 기능(연결 기능과 함께 켜진다)이 켜져 있는가. */
suspend fun PickleApi.schedulesEnabled(accessToken: String): ApiResult<Boolean> =
    get("v1/schedules", accessToken) { !WireJson.decodeFromString<SchedulesResponse>(it).disabled }

suspend fun PickleApi.scheduleRuns(accessToken: String, id: String): ApiResult<List<ScheduleRun>> =
    get("v1/schedules/$id/runs", accessToken) { WireJson.decodeFromString<ScheduleRunsResponse>(it).runs }

/** 준 값만 바꾼다. [version] 이 다르면 409. */
suspend fun PickleApi.updateSchedule(
    accessToken: String,
    id: String,
    version: Int,
    state: String? = null,
    rule: ScheduleRule? = null,
    instruction: String? = null,
): ApiResult<Unit> {
    val body = JsonObject(
        buildMap {
            put("version", JsonPrimitive(version))
            state?.let { put("state", JsonPrimitive(it)) }
            rule?.let { put("rule", WireJson.encodeToJsonElement(ScheduleRule.serializer(), it)) }
            instruction?.let { put("instruction", JsonPrimitive(it)) }
        },
    ).toString()
    return call(HttpMethod.Patch, scheduleUrl(id), accessToken, body) { }
}

suspend fun PickleApi.deleteSchedule(accessToken: String, id: String): ApiResult<Unit> =
    call(HttpMethod.Delete, scheduleUrl(id), accessToken) { }

private fun PickleApi.scheduleUrl(id: String) = endpoint("v1/schedules", segment = id)

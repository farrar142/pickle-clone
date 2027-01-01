package app.pickleclone.protocol

import kotlin.math.abs
import kotlin.time.Clock
import kotlin.time.Instant
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.datetime.LocalDate
import kotlinx.datetime.TimeZone
import kotlinx.datetime.daysUntil
import kotlinx.datetime.toLocalDateTime
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement

// 휴대폰 캘린더(명세 15 §7). 서버의 `deviceCalendar.ts` 와 같은 꼴이다.
// 시각은 ISO 순간이고, 종일이면 `YYYY-MM-DD` 이며 끝은 마지막 날의 다음 날이다.

const val CALENDAR_LIST = "calendar.list"
const val CALENDAR_WRITE = "calendar.write"
private const val EVENT_LIMIT = 500

/** 두 번 쓰지 않으려고 남기는 카드 id 의 수. */
private const val WRITTEN_KEPT = 200

@Serializable
data class PhoneEvent(
    /** 반복 일정은 그 한 번을 가리킨다. */
    val id: String,
    val calendarId: String,
    val calendar: String,
    val title: String,
    val start: String,
    val end: String,
    val allDay: Boolean,
    val location: String? = null,
    val hasAttendees: Boolean,
    val recurring: Boolean,
    val writable: Boolean,
) {
    val values get() = PhoneEventValues(title, start, end, allDay, location)
}

@Serializable
data class PhoneCalendar(val id: String, val name: String, val writable: Boolean, val primary: Boolean)

@Serializable
data class PhoneEventValues(
    val title: String,
    val start: String,
    val end: String,
    val allDay: Boolean,
    val location: String? = null,
    val memo: String? = null,
    /** 만들기의 반복 규칙(`FREQ=…`). */
    val rrule: String? = null,
)

private val WEEK = listOf("SU", "MO", "TU", "WE", "TH", "FR", "SA")

/** [from] 의 시작에서 [to] 의 시작까지 [timeZone] 의 달력으로 며칠인가. */
fun movedDays(from: PhoneEventValues, to: PhoneEventValues, timeZone: String): Int {
    fun day(v: PhoneEventValues) = if (v.allDay) LocalDate.parse(v.start.take(10)) else Instant.parse(v.start).toLocalDateTime(TimeZone.of(timeZone)).date
    return day(from).daysUntil(day(to))
}

/** 반복 전체를 [days] 일 옮길 때 RRULE 의 요일·날짜도 함께 옮긴다. */
fun shiftRule(rule: String, days: Int): String = rule.split(';').joinToString(";") { part ->
    val value = part.substringAfter('=')
    when (part.substringBefore('=')) {
        "BYDAY" -> "BYDAY=" + value.split(',').joinToString(",") { it.dropLast(2) + WEEK[(WEEK.indexOf(it.takeLast(2)) + days).mod(7)] }
        "BYMONTHDAY" -> value.toIntOrNull()?.plus(days)?.takeIf { it in 1..31 }?.let { "BYMONTHDAY=$it" } ?: part
        else -> part
    }
}

/** OS 캘린더. `update`·`delete` 는 반복 일정이면 그 한 번만 바꾼다. */
interface PhoneCalendarStore {
    /** 읽기와 쓰기 권한이 모두 있는가. */
    fun allowed(): Boolean
    suspend fun calendars(): List<PhoneCalendar>
    suspend fun events(from: Instant, to: Instant): List<PhoneEvent>
    suspend fun find(id: String): PhoneEvent?
    suspend fun create(calendarId: String, values: PhoneEventValues, timeZone: String)
    suspend fun update(id: String, values: PhoneEventValues, timeZone: String)
    suspend fun delete(id: String)

    /** 그 한 번이 [values] 가 되도록 옮긴 만큼, 바뀐 칸만 반복 일정 전체에 적용한다. */
    suspend fun updateAll(id: String, values: PhoneEventValues, timeZone: String)
    suspend fun deleteAll(id: String)

    /** 이미 쓴 확인 카드의 id. 오래된 것부터. */
    var written: List<String>
}

@Serializable
private data class ListParams(val from: String, val to: String, val limit: Int = EVENT_LIMIT)

@Serializable
private data class ListResult(val events: List<PhoneEvent>, val calendars: List<PhoneCalendar>, val truncated: Boolean, val series: Boolean)

@Serializable
private data class WriteParams(
    val actionId: String,
    val op: String,
    val expiresAt: String,
    val timeZone: String,
    val calendarId: String,
    val eventId: String? = null,
    val before: PhoneEventValues? = null,
    val values: PhoneEventValues? = null,
    /** `all` 이면 반복 일정 전체. */
    val scope: String? = null,
)

private fun refused(reason: String) = DeviceAnswer(false, JsonObject(mapOf("reason" to JsonPrimitive(reason))))

/** 시작이 지금에 가까운 것부터 [limit] 개를 남기고 시간순으로 둔다. */
private fun nearest(events: List<PhoneEvent>, now: Instant, limit: Int): List<PhoneEvent> {
    // 종일의 날짜는 그날 0시(UTC)로 친다.
    fun at(e: PhoneEvent) = Instant.parse(if (e.allDay) "${e.start}T00:00:00Z" else e.start)
    return events.sortedBy { abs((at(it) - now).inWholeSeconds) }.take(limit).sortedBy(::at)
}

/** 서버가 이 휴대폰 캘린더에 시키는 일. */
fun calendarTasks(store: PhoneCalendarStore, now: () -> Instant = { Clock.System.now() }): Map<String, DeviceTask> {
    val writing = Mutex()
    val list = DeviceTask { raw ->
        if (!store.allowed()) return@DeviceTask refused("denied")
        val params = WireJson.decodeFromJsonElement<ListParams>(raw)
        val found = store.events(Instant.parse(params.from), Instant.parse(params.to))
        val limit = params.limit.coerceIn(1, EVENT_LIMIT)
        val result = ListResult(nearest(found, now(), limit), store.calendars(), found.size > limit, series = true)
        DeviceAnswer(true, WireJson.encodeToJsonElement(result) as JsonObject)
    }
    suspend fun write(params: WriteParams): DeviceAnswer {
        // 답을 못 받은 서버가 같은 카드를 다시 시킨다.
        if (params.actionId in store.written) return DeviceAnswer(true)
        if (Instant.parse(params.expiresAt) <= now()) return refused("expired")
        if (!store.allowed()) return refused("denied")
        if (params.op == "create") {
            if (store.calendars().none { it.id == params.calendarId && it.writable }) return refused("readonly")
            store.create(params.calendarId, requireNotNull(params.values), params.timeZone)
        } else {
            val current = params.eventId?.let { store.find(it) } ?: return refused("changed")
            if (!current.writable) return refused("readonly")
            if (current.hasAttendees) return refused("attendees")
            if (current.values != params.before?.copy(memo = null)) return refused("changed")
            val all = params.scope == "all"
            when (params.op) {
                "update" -> requireNotNull(params.values).let { if (all) store.updateAll(current.id, it, params.timeZone) else store.update(current.id, it, params.timeZone) }
                "delete" -> if (all) store.deleteAll(current.id) else store.delete(current.id)
                else -> return DeviceAnswer(false)
            }
        }
        store.written = (store.written + params.actionId).takeLast(WRITTEN_KEPT)
        return DeviceAnswer(true)
    }
    return mapOf(
        CALENDAR_LIST to list,
        CALENDAR_WRITE to DeviceTask { raw -> writing.withLock { write(WireJson.decodeFromJsonElement<WriteParams>(raw)) } },
    )
}

/** 캘린더를 켠 내 휴대폰들. [deviceId] 는 이 휴대폰. */
@Serializable
data class CalendarDevices(val available: Boolean, val deviceId: String? = null, val devices: List<CalendarDevice> = emptyList()) {
    val connected get() = devices.any { it.id == deviceId }
}

@Serializable
data class CalendarDevice(val id: String, val model: String? = null)

suspend fun PickleApi.calendarDevices(accessToken: String): ApiResult<CalendarDevices> =
    get("v1/calendar-devices", accessToken) { WireJson.decodeFromString(CalendarDevices.serializer(), it) }

suspend fun PickleApi.enableCalendar(accessToken: String, deviceId: String): ApiResult<Unit> =
    put("v1/devices/$deviceId/calendar", "{}", accessToken) {}

suspend fun PickleApi.disableCalendar(accessToken: String, deviceId: String): ApiResult<Unit> =
    delete("v1/devices/$deviceId/calendar", accessToken) {}

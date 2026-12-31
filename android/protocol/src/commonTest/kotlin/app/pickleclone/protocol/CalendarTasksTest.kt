package app.pickleclone.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.time.Instant
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

private val dentist = PhoneEvent("7:1", "c1", "내 일정", "치과", "2026-12-30T06:00:00Z", "2026-12-30T07:00:00Z", false, hasAttendees = false, recurring = false, writable = true)

private class FakeCalendar(var events: List<PhoneEvent>) : PhoneCalendarStore {
    val wrote = mutableListOf<String>()
    var granted = true
    override suspend fun updateAll(id: String, values: PhoneEventValues, timeZone: String) { wrote += "update all $id ${values.start}" }
    override suspend fun deleteAll(id: String) { wrote += "delete all $id" }
    override var written: List<String> = emptyList()
    override fun allowed() = granted
    override suspend fun calendars() = listOf(PhoneCalendar("c1", "내 일정", writable = true, primary = true), PhoneCalendar("c2", "공휴일", writable = false, primary = false))
    override suspend fun events(from: Instant, to: Instant) = events
    override suspend fun find(id: String) = events.firstOrNull { it.id == id }
    override suspend fun create(calendarId: String, values: PhoneEventValues, timeZone: String) { wrote += "create $calendarId ${values.title}" }
    override suspend fun update(id: String, values: PhoneEventValues, timeZone: String) { wrote += "update $id ${values.start}" }
    override suspend fun delete(id: String) { wrote += "delete $id" }
}

private val now = Instant.parse("2026-12-30T00:00:00Z")

private fun write(actionId: String, op: String, before: PhoneEvent? = dentist, expiresAt: String = "2026-12-31T00:00:00Z", calendarId: String = "c1") =
    WireJson.parseToJsonElement(
        """{"actionId":"$actionId","op":"$op","expiresAt":"$expiresAt","timeZone":"Asia/Seoul","calendarId":"$calendarId",
        "eventId":${before?.let { "\"${it.id}\"" }},
        "before":${before?.let { """{"title":"${it.title}","start":"${it.start}","end":"${it.end}","allDay":false,"location":null}""" }},
        "values":{"title":"치과","start":"2026-12-30T08:00:00.000Z","end":"2026-12-30T09:00:00.000Z","allDay":false,"location":null,"memo":null}}""",
    ) as JsonObject

class CalendarTasksTest {
    @Test
    fun `같은 카드는 한 번만 쓰고 바뀌었거나 만료됐거나 못 쓰는 것은 쓰지 않는다`() = runTest {
        val store = FakeCalendar(listOf(dentist))
        val task = calendarTasks(store) { now }.getValue(CALENDAR_WRITE)
        suspend fun reason(params: JsonObject) = task.run(params).let { if (it.ok) "ok" else it.result?.get("reason")?.jsonPrimitive?.content }

        assertEquals("ok", reason(write("a", "update")))
        assertEquals("ok", reason(write("a", "update")))
        assertEquals(listOf("update 7:1 2026-12-30T08:00:00.000Z"), store.wrote)

        store.wrote.clear()
        assertEquals("expired", reason(write("b", "delete", expiresAt = "2026-12-29T00:00:00Z")))
        assertEquals("changed", reason(write("b", "delete", before = dentist.copy(title = "옛 제목"))))
        assertEquals("changed", reason(write("b", "delete", before = dentist.copy(id = "8:1"))))
        store.events = listOf(dentist.copy(hasAttendees = true))
        assertEquals("attendees", reason(write("b", "delete")))
        store.events = listOf(dentist.copy(writable = false))
        assertEquals("readonly", reason(write("b", "delete")))
        assertEquals("readonly", reason(write("b", "create", before = null, calendarId = "c2")))
        store.granted = false
        assertEquals("denied", reason(write("b", "delete")))
        assertEquals(emptyList(), store.wrote)
    }

    @Test
    fun `scope 가 all 이면 반복 일정 전체를 고치고 지운다`() = runTest {
        val store = FakeCalendar(listOf(dentist.copy(recurring = true)))
        val task = calendarTasks(store) { now }.getValue(CALENDAR_WRITE)
        fun all(actionId: String, op: String) = JsonObject(write(actionId, op) + ("scope" to JsonPrimitive("all")))
        task.run(all("a", "update"))
        task.run(all("b", "delete"))
        assertEquals(listOf("update all 7:1 2026-12-30T08:00:00.000Z", "delete all 7:1"), store.wrote)
    }

    @Test
    fun `전체를 옮긴 날수만큼 반복 요일과 날짜를 옮긴다`() {
        val monday = PhoneEventValues("회의", "2026-12-27T23:00:00Z", "2026-12-28T00:00:00Z", allDay = false)
        val tuesday = monday.copy(start = "2026-12-28T23:00:00Z", end = "2026-12-29T00:00:00Z")
        assertEquals(1, movedDays(monday, tuesday, "Asia/Seoul"))
        assertEquals("FREQ=WEEKLY;BYDAY=TU,SU", shiftRule("FREQ=WEEKLY;BYDAY=MO,SA", 1))
        assertEquals("FREQ=MONTHLY;BYDAY=-1TH", shiftRule("FREQ=MONTHLY;BYDAY=-1FR", -1))
        assertEquals("FREQ=MONTHLY;BYMONTHDAY=14", shiftRule("FREQ=MONTHLY;BYMONTHDAY=15", -1))
    }

    @Test
    fun `지금에 가까운 일정을 남기고 잘렸다고 적는다`() = runTest {
        val far = dentist.copy(id = "far", start = "2026-10-05T00:00:00Z", end = "2026-10-05T01:00:00Z")
        val today = dentist.copy(id = "today", start = "2026-12-30", end = "2026-12-31", allDay = true)
        val store = FakeCalendar(listOf(far, dentist, today))
        val params = JsonObject(mapOf("from" to JsonPrimitive("2026-09-01T00:00:00Z"), "to" to JsonPrimitive("2027-03-01T00:00:00Z"), "limit" to JsonPrimitive(2)))
        val result = calendarTasks(store) { now }.getValue(CALENDAR_LIST).run(params).result!!
        assertEquals(listOf("today", "7:1"), (result["events"] as JsonArray).map { it.jsonObject.getValue("id").jsonPrimitive.content })
        assertEquals("true", result.getValue("truncated").jsonPrimitive.content)
        assertEquals("true", result.getValue("series").jsonPrimitive.content)
    }
}

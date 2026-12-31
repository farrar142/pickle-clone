@file:OptIn(ExperimentalForeignApi::class, BetaInteropApi::class)

package app.pickleclone.ui.proactive

import androidx.compose.runtime.Composable
import app.pickleclone.protocol.PhoneCalendar
import app.pickleclone.protocol.PhoneEvent
import app.pickleclone.protocol.PhoneEventValues
import app.pickleclone.protocol.movedDays
import kotlin.time.Duration.Companion.seconds
import kotlin.time.Instant
import kotlinx.cinterop.BetaInteropApi
import kotlinx.cinterop.CPointer
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.ObjCObjectVar
import kotlinx.cinterop.alloc
import kotlinx.cinterop.memScoped
import kotlinx.cinterop.ptr
import kotlinx.cinterop.value
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.withContext
import kotlinx.datetime.DatePeriod
import kotlinx.datetime.LocalDate
import kotlinx.datetime.TimeZone
import kotlinx.datetime.atStartOfDayIn
import kotlinx.datetime.daysUntil
import kotlinx.datetime.minus
import kotlinx.datetime.plus
import kotlinx.datetime.toLocalDateTime
import platform.EventKit.EKCalendar
import platform.EventKit.EKEntityType
import platform.EventKit.EKEvent
import platform.EventKit.EKEventStore
import platform.EventKit.EKRecurrenceDayOfWeek
import platform.EventKit.EKRecurrenceEnd
import platform.EventKit.EKRecurrenceFrequency
import platform.EventKit.EKRecurrenceRule
import platform.EventKit.EKSpan
import platform.Foundation.NSDate
import platform.Foundation.NSError
import platform.Foundation.NSNumber
import platform.Foundation.NSURL
import platform.Foundation.NSUserDefaults
import platform.Foundation.dateWithTimeIntervalSince1970
import platform.Foundation.timeIntervalSince1970
import platform.UIKit.UIApplication
import platform.UIKit.UIApplicationOpenSettingsURLString
import platform.darwin.dispatch_async
import platform.darwin.dispatch_get_main_queue

private const val WRITTEN = "pickle.calendar.written"

/** `EKAuthorizationStatusFullAccess`(iOS 17). */
private const val FULL_ACCESS = 3L

private fun NSDate.instant() = Instant.fromEpochSeconds(timeIntervalSince1970.toLong())

private fun Instant.date() = NSDate.dateWithTimeIntervalSince1970(epochSeconds.toDouble())

/** 종일 일정은 이 휴대폰 시간대의 날짜다. */
private fun NSDate.day() = instant().toLocalDateTime(TimeZone.currentSystemDefault()).date

private fun LocalDate.midnight() = atStartOfDayIn(TimeZone.currentSystemDefault()).date()

/** 서버가 확인해 보낸 RRULE(`FREQ`·`INTERVAL`·`COUNT`·`UNTIL`·`BYDAY`·`BYMONTHDAY`). */
private fun recurrence(rule: String): EKRecurrenceRule {
    val parts = rule.split(';').associate { it.substringBefore('=') to it.substringAfter('=') }
    val frequency = when (parts["FREQ"]) {
        "DAILY" -> EKRecurrenceFrequency.EKRecurrenceFrequencyDaily
        "WEEKLY" -> EKRecurrenceFrequency.EKRecurrenceFrequencyWeekly
        "MONTHLY" -> EKRecurrenceFrequency.EKRecurrenceFrequencyMonthly
        else -> EKRecurrenceFrequency.EKRecurrenceFrequencyYearly
    }
    // `EKWeekday` 는 일요일이 1이다.
    val week = listOf("SU", "MO", "TU", "WE", "TH", "FR", "SA")
    val days = parts["BYDAY"]?.split(',')?.map {
        EKRecurrenceDayOfWeek.dayOfWeek((week.indexOf(it.takeLast(2)) + 1).toLong(), it.dropLast(2).toLongOrNull() ?: 0L)
    }
    val until = parts["UNTIL"]?.let {
        val day = LocalDate(it.take(4).toInt(), it.substring(4, 6).toInt(), it.substring(6, 8).toInt())
        // 날짜만 있으면 그날까지다.
        val last = if (it.length == 8) day.plus(DatePeriod(days = 1)).atStartOfDayIn(TimeZone.currentSystemDefault()) - 1.seconds
        else Instant.parse("${day}T${it.substring(9, 11)}:${it.substring(11, 13)}:${it.substring(13, 15)}Z")
        EKRecurrenceEnd.recurrenceEndWithEndDate(last.date())
    }
    val end = until ?: parts["COUNT"]?.let { EKRecurrenceEnd.recurrenceEndWithOccurrenceCount(it.toULong()) }
    return EKRecurrenceRule(
        recurrenceWithFrequency = frequency,
        interval = parts["INTERVAL"]?.toLong() ?: 1L,
        daysOfTheWeek = days,
        daysOfTheMonth = parts["BYMONTHDAY"]?.let { listOf(NSNumber(int = it.toInt())) },
        monthsOfTheYear = null,
        weeksOfTheYear = null,
        daysOfTheYear = null,
        setPositions = null,
        end = end,
    )
}

/** 반복 전체를 [days] 일 옮길 때 규칙의 요일·날짜도 함께 옮긴다. */
private fun EKRecurrenceRule.shifted(days: Int) = EKRecurrenceRule(
    recurrenceWithFrequency = frequency,
    interval = interval,
    daysOfTheWeek = daysOfTheWeek?.map {
        val day = it as EKRecurrenceDayOfWeek
        EKRecurrenceDayOfWeek.dayOfWeek((day.dayOfTheWeek - 1 + days).mod(7L) + 1, day.weekNumber)
    },
    daysOfTheMonth = daysOfTheMonth?.map {
        val date = (it as NSNumber).intValue
        NSNumber(int = if (date + days in 1..31) date + days else date)
    },
    monthsOfTheYear = monthsOfTheYear,
    weeksOfTheYear = weeksOfTheYear,
    daysOfTheYear = daysOfTheYear,
    setPositions = setPositions,
    end = recurrenceEnd,
)

/** EventKit. 일정의 id 는 `식별자|시작` 이라 반복 일정의 한 번을 가리킨다. `NSCalendarsFullAccessUsageDescription` 이 있는 앱에서 쓴다. */
class IosPhoneCalendar : PhoneCalendarPlatform {
    private val defaults get() = NSUserDefaults.standardUserDefaults

    /** 권한이 바뀌면 새로 만든다. 권한 전에 만든 것은 비어 있다. */
    private var store = EKEventStore()

    override var written: List<String>
        get() = defaults.stringForKey(WRITTEN)?.split(',').orEmpty()
        set(value) = defaults.setObject(value.joinToString(","), forKey = WRITTEN)

    override fun allowed() = EKEventStore.authorizationStatusForEntityType(EKEntityType.EKEntityTypeEvent) == FULL_ACCESS

    private fun all(): List<EKCalendar> = store.calendarsForEntityType(EKEntityType.EKEntityTypeEvent).filterIsInstance<EKCalendar>()

    override suspend fun calendars(): List<PhoneCalendar> = withContext(Dispatchers.IO) {
        val primary = store.defaultCalendarForNewEvents?.calendarIdentifier
        all().map { PhoneCalendar(it.calendarIdentifier, it.title, it.allowsContentModifications, it.calendarIdentifier == primary) }
    }

    private fun matching(from: Instant, to: Instant): List<EKEvent> =
        store.eventsMatchingPredicate(store.predicateForEventsWithStartDate(from.date(), to.date(), null)).filterIsInstance<EKEvent>()

    private fun id(event: EKEvent) = "${event.eventIdentifier}|${event.startDate!!.instant().epochSeconds}"

    private fun read(event: EKEvent): PhoneEvent {
        val allDay = event.allDay
        val start = event.startDate!!
        val end = event.endDate!!
        return PhoneEvent(
            id = id(event),
            calendarId = event.calendar?.calendarIdentifier.orEmpty(),
            calendar = event.calendar?.title.orEmpty(),
            title = event.title.orEmpty(),
            start = if (allDay) start.day().toString() else start.instant().toString(),
            // 종일의 끝은 마지막 날 23:59:59 로 적혀 있다.
            end = if (allDay) end.day().plus(DatePeriod(days = 1)).toString() else end.instant().toString(),
            allDay = allDay,
            location = event.location?.takeIf { it.isNotBlank() },
            hasAttendees = event.hasAttendees,
            recurring = event.hasRecurrenceRules || event.isDetached,
            writable = event.calendar?.allowsContentModifications == true,
        )
    }

    override suspend fun events(from: Instant, to: Instant): List<PhoneEvent> = withContext(Dispatchers.IO) { matching(from, to).map(::read) }

    private fun event(key: String): EKEvent? {
        val start = key.substringAfterLast('|').toLongOrNull() ?: return null
        return matching(Instant.fromEpochSeconds(start - 1), Instant.fromEpochSeconds(start + 1)).firstOrNull { id(it) == key }
    }

    override suspend fun find(id: String): PhoneEvent? = withContext(Dispatchers.IO) { event(id)?.let(::read) }

    private fun fill(event: EKEvent, values: PhoneEventValues) {
        event.title = values.title
        event.location = values.location
        event.allDay = values.allDay
        if (values.allDay) {
            event.startDate = LocalDate.parse(values.start).midnight()
            event.endDate = LocalDate.parse(values.end).minus(DatePeriod(days = 1)).midnight()
        } else {
            event.startDate = Instant.parse(values.start).date()
            event.endDate = Instant.parse(values.end).date()
        }
    }

    private fun commit(write: (CPointer<ObjCObjectVar<NSError?>>) -> Boolean) = memScoped {
        val error = alloc<ObjCObjectVar<NSError?>>()
        check(write(error.ptr)) { "캘린더에 쓰지 못했다: ${error.value?.code}" }
    }

    override suspend fun create(calendarId: String, values: PhoneEventValues, timeZone: String) {
        withContext(Dispatchers.IO) {
            val event = EKEvent.eventWithEventStore(store)
            event.calendar = all().first { it.calendarIdentifier == calendarId }
            fill(event, values)
            event.notes = values.memo
            values.rrule?.let { event.addRecurrenceRule(recurrence(it)) }
            val span = if (values.rrule == null) EKSpan.EKSpanThisEvent else EKSpan.EKSpanFutureEvents
            commit { store.saveEvent(event, span, true, it) }
        }
    }

    override suspend fun update(id: String, values: PhoneEventValues, timeZone: String) {
        withContext(Dispatchers.IO) {
            val event = checkNotNull(event(id))
            fill(event, values)
            commit { store.saveEvent(event, EKSpan.EKSpanThisEvent, true, it) }
        }
    }

    override suspend fun delete(id: String) {
        withContext(Dispatchers.IO) {
            val event = checkNotNull(event(id))
            commit { store.removeEvent(event, EKSpan.EKSpanThisEvent, true, it) }
        }
    }

    /** 반복 일정의 첫 회차. 여기부터 뒤를 바꾸면 전체가 바뀐다. */
    private fun first(target: EKEvent) = target.eventIdentifier?.let { store.eventWithIdentifier(it) } ?: target

    override suspend fun updateAll(id: String, values: PhoneEventValues, timeZone: String) {
        withContext(Dispatchers.IO) {
            val target = checkNotNull(event(id))
            val current = read(target).values
            val event = first(target)
            if (values.title != current.title) event.title = values.title
            if (values.location != current.location) event.location = values.location
            if (values.start != current.start || values.end != current.end || values.allDay != current.allDay) {
                val begin = read(event).start
                val days = movedDays(current, values, timeZone)
                if (days != 0) {
                    event.recurrenceRules?.map { it as EKRecurrenceRule }?.forEach {
                        event.removeRecurrenceRule(it)
                        event.addRecurrenceRule(it.shifted(days))
                    }
                }
                event.allDay = values.allDay
                if (values.allDay) {
                    val from = LocalDate.parse(values.start)
                    val moved = LocalDate.parse(begin.take(10)).plus(DatePeriod(days = LocalDate.parse(current.start.take(10)).daysUntil(from)))
                    event.startDate = moved.midnight()
                    event.endDate = moved.plus(DatePeriod(days = from.daysUntil(LocalDate.parse(values.end)) - 1)).midnight()
                } else {
                    val from = Instant.parse(values.start)
                    val moved = Instant.parse(begin) + (from - Instant.parse(current.start))
                    event.startDate = moved.date()
                    event.endDate = (moved + (Instant.parse(values.end) - from)).date()
                }
            }
            commit { store.saveEvent(event, EKSpan.EKSpanFutureEvents, true, it) }
        }
    }

    override suspend fun deleteAll(id: String) {
        withContext(Dispatchers.IO) {
            val event = first(checkNotNull(event(id)))
            commit { store.removeEvent(event, EKSpan.EKSpanFutureEvents, true, it) }
        }
    }

    @Composable
    override fun rememberAsk(onAnswer: () -> Unit): () -> Unit = {
        EKEventStore().requestFullAccessToEventsWithCompletion { _, _ ->
            dispatch_async(dispatch_get_main_queue()) {
                store = EKEventStore()
                onAnswer()
            }
        }
    }

    override fun openSettings() {
        val url = NSURL.URLWithString(UIApplicationOpenSettingsURLString) ?: return
        UIApplication.sharedApplication.openURL(url, emptyMap<Any?, Any>(), null)
    }
}

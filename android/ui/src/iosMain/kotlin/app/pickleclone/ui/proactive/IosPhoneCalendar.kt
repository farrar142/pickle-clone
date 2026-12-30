@file:OptIn(ExperimentalForeignApi::class, BetaInteropApi::class)

package app.pickleclone.ui.proactive

import androidx.compose.runtime.Composable
import app.pickleclone.protocol.PhoneCalendar
import app.pickleclone.protocol.PhoneEvent
import app.pickleclone.protocol.PhoneEventValues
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
import kotlinx.datetime.minus
import kotlinx.datetime.plus
import kotlinx.datetime.toLocalDateTime
import platform.EventKit.EKCalendar
import platform.EventKit.EKEntityType
import platform.EventKit.EKEvent
import platform.EventKit.EKEventStore
import platform.EventKit.EKSpan
import platform.Foundation.NSDate
import platform.Foundation.NSError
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
            commit { store.saveEvent(event, EKSpan.EKSpanThisEvent, true, it) }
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

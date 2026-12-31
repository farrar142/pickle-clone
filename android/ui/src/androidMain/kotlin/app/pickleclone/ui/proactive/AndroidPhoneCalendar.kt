package app.pickleclone.ui.proactive

import android.Manifest
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.database.Cursor
import android.net.Uri
import android.provider.CalendarContract.Attendees
import android.provider.CalendarContract.Calendars
import android.provider.CalendarContract.Events
import android.provider.CalendarContract.Instances
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import app.pickleclone.protocol.PhoneCalendar
import app.pickleclone.protocol.PhoneEvent
import app.pickleclone.protocol.PhoneEventValues
import app.pickleclone.protocol.movedDays
import app.pickleclone.protocol.shiftRule
import kotlin.time.Instant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private val PERMISSIONS = arrayOf(Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR)
private const val WRITTEN = "written"
private const val DAY_MS = 24 * 60 * 60_000L

/** 종일 일정은 UTC 0시로 적힌다. */
private fun millis(value: String, allDay: Boolean) = Instant.parse(if (allDay) "${value}T00:00:00Z" else value).toEpochMilliseconds()

private fun text(millis: Long, allDay: Boolean) = Instant.fromEpochMilliseconds(millis).toString().let { if (allDay) it.take(10) else it }

/** 반복 일정의 예외를 만들 때는 끝 대신 길이를 준다. */
private fun duration(values: PhoneEventValues): String {
    val length = millis(values.end, values.allDay) - millis(values.start, values.allDay)
    return if (values.allDay) "P${length / DAY_MS}D" else "PT${length / 1000}S"
}

/** 안드로이드 캘린더 제공자. 일정의 id 는 `이벤트:시작` 이라 반복 일정의 한 번을 가리킨다. */
class AndroidPhoneCalendar(private val context: Context) : PhoneCalendarPlatform {
    private val prefs by lazy { context.getSharedPreferences("pickle_calendar", Context.MODE_PRIVATE) }
    private val resolver get() = context.contentResolver

    override var written: List<String>
        get() = prefs.getString(WRITTEN, null)?.split(',').orEmpty()
        set(value) {
            // 쓴 직후에 앱이 죽어도 남아야 두 번 쓰지 않는다.
            prefs.edit().putString(WRITTEN, value.joinToString(",")).commit()
        }

    override fun allowed() = PERMISSIONS.all { context.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }

    // null 은 읽지 못한 것이다. 빈 목록과 다르다.
    private fun <T> query(uri: Uri, columns: Array<String>, selection: String? = null, row: (Cursor) -> T): List<T> =
        (resolver.query(uri, columns, selection, null, null) ?: error("캘린더를 읽지 못했다")).use { cursor ->
            buildList { while (cursor.moveToNext()) add(row(cursor)) }
        }

    override suspend fun calendars(): List<PhoneCalendar> = withContext(Dispatchers.IO) {
        val columns = arrayOf(Calendars._ID, Calendars.CALENDAR_DISPLAY_NAME, Calendars.CALENDAR_ACCESS_LEVEL, Calendars.IS_PRIMARY)
        query(Calendars.CONTENT_URI, columns, "${Calendars.VISIBLE} = 1") {
            PhoneCalendar(it.getString(0), it.getString(1).orEmpty(), it.getInt(2) >= Calendars.CAL_ACCESS_CONTRIBUTOR, it.getInt(3) == 1)
        }
    }

    private class Instance(val eventId: Long, val begin: Long, val originalId: String?, val rrule: String?, val event: PhoneEvent)

    private fun instances(from: Long, to: Long): List<Instance> {
        val uri = Instances.CONTENT_URI.buildUpon().also {
            ContentUris.appendId(it, from)
            ContentUris.appendId(it, to)
        }.build()
        val columns = arrayOf(
            Instances.EVENT_ID, Instances.BEGIN, Instances.END, Instances.TITLE, Instances.ALL_DAY, Instances.EVENT_LOCATION,
            Instances.CALENDAR_ID, Instances.CALENDAR_DISPLAY_NAME, Instances.CALENDAR_ACCESS_LEVEL, Instances.RRULE, Instances.RDATE, Instances.ORIGINAL_ID,
        )
        val selection = "${Instances.VISIBLE} = 1 AND (${Instances.STATUS} IS NULL OR ${Instances.STATUS} != ${Events.STATUS_CANCELED})"
        return query(uri, columns, selection) {
            val eventId = it.getLong(0)
            val begin = it.getLong(1)
            val allDay = it.getInt(4) == 1
            val rrule = it.getString(9)?.takeIf(String::isNotEmpty)
            val originalId = it.getString(11)?.takeIf(String::isNotEmpty)
            val event = PhoneEvent(
                id = "$eventId:$begin",
                calendarId = it.getString(6),
                calendar = it.getString(7).orEmpty(),
                title = it.getString(3).orEmpty(),
                start = text(begin, allDay),
                end = text(it.getLong(2), allDay),
                allDay = allDay,
                location = it.getString(5)?.takeIf(String::isNotBlank),
                hasAttendees = false,
                recurring = rrule != null || originalId != null || !it.getString(10).isNullOrEmpty(),
                writable = it.getInt(8) >= Calendars.CAL_ACCESS_CONTRIBUTOR,
            )
            Instance(eventId, begin, originalId, rrule, event)
        }
    }

    /** 주최자 말고 다른 사람이 있는 일정. */
    private fun invited(ids: List<Long>): Set<Long> = ids.distinct().chunked(500).flatMap { chunk ->
        val selection = "${Attendees.EVENT_ID} IN (${chunk.joinToString(",")}) AND ${Attendees.ATTENDEE_RELATIONSHIP} != ${Attendees.RELATIONSHIP_ORGANIZER}"
        query(Attendees.CONTENT_URI, arrayOf(Attendees.EVENT_ID), selection) { it.getLong(0) }
    }.toSet()

    private fun withAttendees(found: List<Instance>): List<PhoneEvent> {
        val invited = invited(found.map { it.eventId })
        return found.map { it.event.copy(hasAttendees = it.eventId in invited) }
    }

    override suspend fun events(from: Instant, to: Instant): List<PhoneEvent> = withContext(Dispatchers.IO) {
        withAttendees(instances(from.toEpochMilliseconds(), to.toEpochMilliseconds()))
    }

    private fun instance(id: String): Instance? {
        val begin = id.substringAfter(':').toLongOrNull() ?: return null
        return instances(begin, begin + 1).firstOrNull { it.event.id == id }
    }

    override suspend fun find(id: String): PhoneEvent? = withContext(Dispatchers.IO) {
        instance(id)?.let { withAttendees(listOf(it)).single() }
    }

    private fun content(values: PhoneEventValues, timeZone: String) = ContentValues().apply {
        put(Events.TITLE, values.title)
        put(Events.EVENT_LOCATION, values.location.orEmpty())
        put(Events.ALL_DAY, if (values.allDay) 1 else 0)
        put(Events.DTSTART, millis(values.start, values.allDay))
        put(Events.EVENT_TIMEZONE, if (values.allDay) "UTC" else timeZone)
    }

    override suspend fun create(calendarId: String, values: PhoneEventValues, timeZone: String) {
        withContext(Dispatchers.IO) {
            val row = content(values, timeZone).apply {
                put(Events.CALENDAR_ID, calendarId.toLong())
                val rule = values.rrule
                // 반복 일정은 끝 대신 길이를 준다.
                if (rule == null) {
                    put(Events.DTEND, millis(values.end, values.allDay))
                } else {
                    put(Events.RRULE, rule)
                    put(Events.DURATION, duration(values))
                }
                values.memo?.let { put(Events.DESCRIPTION, it) }
            }
            checkNotNull(resolver.insert(Events.CONTENT_URI, row)) { "일정을 넣지 못했다" }
        }
    }

    /** 반복 일정의 한 번은 예외 행으로 쓴다. */
    private fun exception(target: Instance, row: ContentValues) {
        row.put(Events.ORIGINAL_INSTANCE_TIME, target.begin)
        val uri = ContentUris.withAppendedId(Events.CONTENT_EXCEPTION_URI, target.eventId)
        checkNotNull(resolver.insert(uri, row)) { "반복 일정을 바꾸지 못했다" }
    }

    private fun updateEvent(eventId: Long, row: ContentValues) {
        check(resolver.update(ContentUris.withAppendedId(Events.CONTENT_URI, eventId), row, null, null) == 1) { "일정을 바꾸지 못했다" }
    }

    override suspend fun update(id: String, values: PhoneEventValues, timeZone: String) {
        withContext(Dispatchers.IO) {
            val target = checkNotNull(instance(id))
            val row = content(values, timeZone)
            if (target.rrule != null) {
                exception(target, row.apply { put(Events.DURATION, duration(values)) })
            } else {
                updateEvent(target.eventId, row.apply { put(Events.DTEND, millis(values.end, values.allDay)) })
            }
        }
    }

    override suspend fun delete(id: String) {
        withContext(Dispatchers.IO) {
            val target = checkNotNull(instance(id))
            val canceled = ContentValues().apply { put(Events.STATUS, Events.STATUS_CANCELED) }
            when {
                target.rrule != null -> exception(target, canceled)
                // 예외 행을 지우면 원래의 한 번이 되살아난다.
                target.originalId != null -> updateEvent(target.eventId, canceled)
                else -> check(resolver.delete(ContentUris.withAppendedId(Events.CONTENT_URI, target.eventId), null, null) == 1) { "일정을 지우지 못했다" }
            }
        }
    }

    /** 반복 일정의 원본 행. 예외 행이면 그 원본이다. */
    private fun master(target: Instance) = target.originalId?.toLong() ?: target.eventId

    override suspend fun updateAll(id: String, values: PhoneEventValues, timeZone: String) {
        withContext(Dispatchers.IO) {
            val target = checkNotNull(instance(id))
            val master = master(target)
            val current = target.event.values
            val row = ContentValues()
            if (values.title != current.title) row.put(Events.TITLE, values.title)
            if (values.location != current.location) row.put(Events.EVENT_LOCATION, values.location.orEmpty())
            if (values.start != current.start || values.end != current.end || values.allDay != current.allDay) {
                val (start, rule) = query(ContentUris.withAppendedId(Events.CONTENT_URI, master), arrayOf(Events.DTSTART, Events.RRULE)) { it.getLong(0) to it.getString(1) }.single()
                val days = movedDays(current, values, timeZone)
                if (days != 0 && !rule.isNullOrEmpty()) row.put(Events.RRULE, shiftRule(rule, days))
                val moved = start + millis(values.start, values.allDay) - millis(current.start, current.allDay)
                row.put(Events.ALL_DAY, if (values.allDay) 1 else 0)
                row.put(Events.DTSTART, moved)
                row.put(Events.DURATION, duration(values))
                row.put(Events.EVENT_TIMEZONE, if (values.allDay) "UTC" else timeZone)
            }
            if (row.size() > 0) updateEvent(master, row)
        }
    }

    override suspend fun deleteAll(id: String) {
        withContext(Dispatchers.IO) {
            val master = master(checkNotNull(instance(id)))
            check(resolver.delete(ContentUris.withAppendedId(Events.CONTENT_URI, master), null, null) == 1) { "일정을 지우지 못했다" }
            // 따로 고친 회차(예외 행)가 남지 않게 한다.
            for (exception in query(Events.CONTENT_URI, arrayOf(Events._ID), "${Events.ORIGINAL_ID} = $master AND ${Events.DELETED} = 0") { it.getLong(0) }) {
                resolver.delete(ContentUris.withAppendedId(Events.CONTENT_URI, exception), null, null)
            }
        }
    }

    @Composable
    override fun rememberAsk(onAnswer: () -> Unit): () -> Unit {
        val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { onAnswer() }
        return { ask.launch(PERMISSIONS) }
    }

    override fun openSettings() =
        context.startActivity(
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
}

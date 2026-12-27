package app.pickleclone.ui

import kotlinx.datetime.LocalDate
import kotlinx.datetime.LocalDateTime
import kotlinx.datetime.TimeZone
import kotlinx.datetime.number
import kotlinx.datetime.toLocalDateTime
import kotlinx.datetime.todayIn
import kotlin.time.Clock
import kotlin.time.Instant

/** 화면에 쓰는 날짜·시각 글자. 서버 시각(ISO 8601)은 [zone] 의 시각으로 바꿔 보인다. */
internal fun localOf(iso: String, zone: TimeZone = TimeZone.currentSystemDefault()): LocalDateTime? =
    runCatching { Instant.parse(iso).toLocalDateTime(zone) }.getOrNull()

/** 「12월 3일」 */
internal fun LocalDate.monthDay(): String = "${month.number}월 ${day}일"

/** 「12월 3일 09:00」 */
internal fun LocalDateTime.monthDayTime(): String = "${date.monthDay()} ${hour.twoDigits()}:${minute.twoDigits()}"

/** 올해면 해를 빼고 보인다. */
internal fun LocalDate.monthDayWithYear(thisYear: Int = thisYear()): String = if (year == thisYear) monthDay() else "${year}년 ${monthDay()}"

internal fun thisYear(): Int = Clock.System.todayIn(TimeZone.currentSystemDefault()).year

/** 카드 식의 `now`: UTC, 밀리초까지. */
internal fun utcMillisText(at: Instant): String {
    val t = at.toLocalDateTime(TimeZone.UTC)
    val date = "${t.year.toString().padStart(4, '0')}-${t.month.number.twoDigits()}-${t.day.twoDigits()}"
    return "${date}T${t.hour.twoDigits()}:${t.minute.twoDigits()}:${t.second.twoDigits()}.${(t.nanosecond / 1_000_000).toString().padStart(3, '0')}Z"
}

private fun Int.twoDigits(): String = toString().padStart(2, '0')

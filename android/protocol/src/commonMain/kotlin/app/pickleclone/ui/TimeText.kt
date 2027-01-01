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
fun localOf(iso: String, zone: TimeZone = TimeZone.currentSystemDefault()): LocalDateTime? =
    runCatching { Instant.parse(iso).toLocalDateTime(zone) }.getOrNull()

/** 화면 언어(`ko`·`en`·`ja`). 앱이 시작할 때와 언어를 바꿀 때 정한다. */
var uiLanguage: String = "ko"
    set(value) {
        field = value.take(2).takeIf { it == "en" || it == "ja" } ?: "ko"
    }

private val ENGLISH_MONTHS = listOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")

/** 「12월 3일」·「Dec 3」·「12月3日」 */
fun LocalDate.monthDay(): String = when (uiLanguage) {
    "en" -> "${ENGLISH_MONTHS[month.ordinal]} $day"
    "ja" -> "${month.number}月${day}日"
    else -> "${month.number}월 ${day}일"
}

/** 「2025년 12월」·「Dec 2025」·「2025年12月」 */
fun LocalDate.yearMonth(): String = when (uiLanguage) {
    "en" -> "${ENGLISH_MONTHS[month.ordinal]} $year"
    "ja" -> "${year}年${month.number}月"
    else -> "${year}년 ${month.number}월"
}

/** 「09:00」 */
fun LocalDateTime.clockTime(): String = "${hour.twoDigits()}:${minute.twoDigits()}"

/** 「12월 3일 09:00」 */
fun LocalDateTime.monthDayTime(): String = "${date.monthDay()}${if (uiLanguage == "en") "," else ""} ${hour.twoDigits()}:${minute.twoDigits()}"

/** 올해면 해를 빼고 보인다. */
fun LocalDate.monthDayWithYear(thisYear: Int = thisYear()): String = when {
    year == thisYear -> monthDay()
    uiLanguage == "en" -> "${monthDay()}, $year"
    uiLanguage == "ja" -> "${year}年${monthDay()}"
    else -> "${year}년 ${monthDay()}"
}

fun thisYear(): Int = Clock.System.todayIn(TimeZone.currentSystemDefault()).year

/** 카드 식의 `now`: UTC, 밀리초까지. */
fun utcMillisText(at: Instant): String {
    val t = at.toLocalDateTime(TimeZone.UTC)
    val date = "${t.year.toString().padStart(4, '0')}-${t.month.number.twoDigits()}-${t.day.twoDigits()}"
    return "${date}T${t.hour.twoDigits()}:${t.minute.twoDigits()}:${t.second.twoDigits()}.${(t.nanosecond / 1_000_000).toString().padStart(3, '0')}Z"
}

private fun Int.twoDigits(): String = toString().padStart(2, '0')

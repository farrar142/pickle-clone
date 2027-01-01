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

private val TRADITIONAL_REGIONS = setOf("TW", "HK", "MO")

/** 번체를 쓰는 중국어 태그인가. 글자 표시가 없으면 지역으로 가른다. */
fun isTraditionalChinese(tag: String): Boolean {
    val parts = tag.split('-', '_')
    if (!parts.first().equals("zh", ignoreCase = true)) return false
    return "Hant" in parts || ("Hans" !in parts && parts.any { it in TRADITIONAL_REGIONS })
}

/** 언어 태그를 화면 언어(`ko`·`en`·`ja`·`zh-Hant`·`tr`)로. 모르면 `ko`. */
fun screenLanguage(tag: String): String {
    val language = tag.split('-', '_').first().lowercase()
    return when {
        language == "en" || language == "ja" || language == "tr" -> language
        isTraditionalChinese(tag) -> "zh-Hant"
        else -> "ko"
    }
}

/** 화면 언어. 앱이 시작할 때와 언어를 바꿀 때 정한다. */
var uiLanguage: String = "ko"
    set(value) {
        field = screenLanguage(value)
    }

private val ENGLISH_MONTHS = listOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
private val TURKISH_MONTHS = listOf("Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara")

/** 「12월 3일」·「Dec 3」·「12月3日」·「3 Ara」 */
fun LocalDate.monthDay(): String = when (uiLanguage) {
    "en" -> "${ENGLISH_MONTHS[month.ordinal]} $day"
    "ja", "zh-Hant" -> "${month.number}月${day}日"
    "tr" -> "$day ${TURKISH_MONTHS[month.ordinal]}"
    else -> "${month.number}월 ${day}일"
}

/** 「2025년 12월」·「Dec 2025」·「2025年12月」 */
fun LocalDate.yearMonth(): String = when (uiLanguage) {
    "en" -> "${ENGLISH_MONTHS[month.ordinal]} $year"
    "ja", "zh-Hant" -> "${year}年${month.number}月"
    "tr" -> "${TURKISH_MONTHS[month.ordinal]} $year"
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
    uiLanguage == "ja" || uiLanguage == "zh-Hant" -> "${year}年${monthDay()}"
    uiLanguage == "tr" -> "${monthDay()} $year"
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

package app.pickleclone.ui

import kotlinx.datetime.LocalDate
import kotlinx.datetime.TimeZone
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.time.Instant

class TimeTextTest {
    private val seoul = TimeZone.of("Asia/Seoul")

    @Test
    fun 서버_시각을_그_시간대의_글자로_바꾼다() {
        assertEquals("12월 3일 09:05", localOf("2026-12-03T00:05:00Z", seoul)?.monthDayTime())
        assertEquals("1월 1일 00:00", localOf("2026-12-31T15:00:00Z", seoul)?.monthDayTime())
        assertEquals("12월 3일 09:05", localOf("2026-12-03T09:05:59.999+09:00", seoul)?.monthDayTime())
        assertNull(localOf("", seoul))
        assertNull(localOf("2026-12-03", seoul))
    }

    @Test
    fun 올해가_아니면_해를_붙인다() {
        assertEquals("3월 5일", LocalDate(2026, 3, 5).monthDayWithYear(thisYear = 2026))
        assertEquals("2027년 3월 5일", LocalDate(2027, 3, 5).monthDayWithYear(thisYear = 2026))
    }

    @Test
    fun 카드의_지금은_밀리초까지_UTC_다() {
        assertEquals("1970-01-01T00:00:00.000Z", utcMillisText(Instant.fromEpochMilliseconds(0)))
        assertEquals("2026-12-03T00:05:09.040Z", utcMillisText(Instant.parse("2026-12-03T09:05:09.040987+09:00")))
    }

    @Test
    fun 날짜는_화면_언어의_꼴로_쓴다() {
        val day = LocalDate(2027, 3, 5)
        try {
            uiLanguage = "en"
            assertEquals("Mar 5", day.monthDayWithYear(thisYear = 2027))
            assertEquals("Mar 5, 2027", day.monthDayWithYear(thisYear = 2026))
            assertEquals("Dec 3, 09:05", localOf("2026-12-03T00:05:00Z", seoul)?.monthDayTime())
            uiLanguage = "ja"
            assertEquals("3月5日", day.monthDay())
            assertEquals("2027年3月5日", day.monthDayWithYear(thisYear = 2026))
            assertEquals("12月3日 09:05", localOf("2026-12-03T00:05:00Z", seoul)?.monthDayTime())
        } finally {
            uiLanguage = "ko"
        }
    }
}

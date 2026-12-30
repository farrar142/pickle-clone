package app.pickleclone

import app.pickleclone.ui.peer.parseStartsAt
import app.pickleclone.ui.uiLanguage
import org.junit.Assert.assertEquals
import org.junit.Test

/** 서버가 한국어로 주는 제안 시각을 화면 언어로 그린다. */
class StartsAtTest {
    @Test
    fun `제안 시각은 화면 언어의 꼴로 쓴다`() {
        val startsAt = parseStartsAt("2026년 12월 26일 (토) 19:00")!!
        try {
            val texts = listOf("ko", "en", "ja").map { language ->
                uiLanguage = language
                startsAt.full(thisYear = 2026)
            }
            assertEquals(listOf("12월 26일 (토) 19:00", "Dec 26 (Sat) 19:00", "12月26日 (土) 19:00"), texts)
        } finally {
            uiLanguage = "ko"
        }
    }
}

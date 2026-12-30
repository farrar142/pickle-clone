package app.pickleclone.interpreter

import kotlin.test.Test
import kotlin.test.assertEquals

class ExprLanguageTest {
    @Test
    fun 지난_때는_화면_언어로_쓴다() {
        val at = Value.Str("2026-12-03T00:00:00.000Z")
        val now = Value.Str("2026-12-03T00:03:00.000Z")
        try {
            val texts = listOf("ko", "en", "ja").map { language ->
                exprLanguage = language
                (callFunction("fmtAgo", listOf(at, now)) as Value.Str).v
            }
            assertEquals(listOf("3분 전", "3m ago", "3分前"), texts)
        } finally {
            exprLanguage = "ko"
        }
    }
}

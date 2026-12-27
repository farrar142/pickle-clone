package app.pickleclone

import kotlin.test.Test
import kotlin.test.assertEquals

class CodePointsTest {
    private val text = "가\uD83D\uDE00나\uD800"

    @Test
    fun 두_칸짜리_글자를_한_글자로_세고_쪼개지_않는다() {
        assertEquals(4, text.codePointLength())
        assertEquals("가\uD83D\uDE00", text.takeCodePoints(2))
        assertEquals(text, text.takeCodePoints(10))
        assertEquals(listOf("가\uD83D\uDE00", "나\uD800"), text.chunkedByCodePoints(2))
        assertEquals(emptyList(), "".chunkedByCodePoints(2))
    }
}

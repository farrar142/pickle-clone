package kr.co.sandcorp.pickle.designsystem

import org.junit.Assert.assertEquals
import org.junit.Test

class KeepWordsTest {
    private val j = "⁠"

    @Test
    fun 어절_안_글자_사이에만_붙이고_공백_자리는_둔다() {
        assertEquals("이${j}름${j}과 생${j}년${j}월${j}일${j}을", "이름과 생년월일을".keepWords())
        assertEquals("a${j}b c", "ab c".keepWords())
    }

    @Test
    fun 문장부호_이모지_줄바꿈_앞뒤는_건드리지_않는다() {
        assertEquals("🌤️ 날${j}씨", "🌤️ 날씨".keepWords())
        assertEquals("가${j}나(다${j}라)\n마", "가나(다라)\n마".keepWords())
        assertEquals("", "".keepWords())
        assertEquals("가", "가".keepWords())
    }
}

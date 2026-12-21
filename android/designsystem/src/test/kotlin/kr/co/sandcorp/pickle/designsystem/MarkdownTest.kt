package kr.co.sandcorp.pickle.designsystem

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownTest {
    private val colors = MarkdownColors(Color.Black, Color.Gray, Color.Blue)
    private fun md(s: String) = markdownToAnnotated(s, colors)

    @Test
    fun 별표와_백틱과_대괄호가_사라지고_글만_남는다() {
        assertEquals("굵게 코드 링크", md("**굵게** `코드` [링크](https://example.com)").text)
    }

    @Test
    fun 굵게는_굵은_글씨로() {
        val a = md("앞 **굵게** 뒤")
        assertEquals("앞 굵게 뒤", a.text)
        val span = a.spanStyles.single()
        assertEquals(FontWeight.Bold, span.item.fontWeight)
        assertEquals("굵게", a.text.substring(span.start, span.end))
    }

    @Test
    fun 목록은_글머리표로() {
        assertEquals("• 하나\n• 둘 **굵**".replace("**", ""), md("- 하나\n* 둘 **굵**").text)
    }

    @Test
    fun 링크는_http_만_살리고_나머지는_글자_그대로() {
        val ok = md("[a](https://x.test/p?q=1)")
        assertEquals(1, ok.getLinkAnnotations(0, ok.length).size)
        val bad = md("[a](javascript:alert(1))")
        assertEquals("[a](javascript:alert(1))", bad.text)
        assertTrue(bad.getLinkAnnotations(0, bad.length).isEmpty())
    }

    @Test
    fun 짝이_없거나_곱셈_별표는_그대로() {
        assertEquals("2 * 3 * 4", md("2 * 3 * 4").text)
        assertEquals("**짝없음", md("**짝없음").text)
        assertEquals("`열린", md("`열린").text)
    }

    @Test
    fun 제목은_굵게() {
        val a = md("# 제목\n본문")
        assertEquals("제목\n본문", a.text)
        assertEquals(FontWeight.Bold, a.spanStyles.first().item.fontWeight)
    }
}

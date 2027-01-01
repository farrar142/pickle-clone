package app.pickleclone.designsystem

import kotlin.test.Test
import kotlin.test.assertEquals

class LinksTest {
    private fun found(s: String) = findLinks(s).map { it.raw }

    @Test
    fun 주소_메일_번호를_찾고_붙은_부호와_조사는_뗀다() {
        assertEquals(listOf("https://a.example/x", "www.example.com"), found("https://a.example/x를 보고 (www.example.com)."))
        assertEquals(listOf("kim@example.com", "010-1234-5678", "+81 90 1234 5678", "1588-1234"), found("kim@example.com 010-1234-5678, +81 90 1234 5678 / 1588-1234"))
        assertEquals(emptyList(), found("2027-01-01 12:30, 1234-5678-9012-3456, 가격 10000원"))
    }

    @Test
    fun 번호와_메일은_쓸_곳으로() {
        assertEquals(LinkTarget.Phone("01012345678"), linkTarget("010-1234-5678"))
        assertEquals(LinkTarget.Call("01012345678"), linkTarget("tel:010-1234-5678"))
        assertEquals(LinkTarget.Phone("01012345678"), linkTarget("sms:01012345678?body=x"))
        assertEquals(LinkTarget.Mail("a@b.com"), linkTarget("mailto:a@b.com?body=x"))
        assertEquals(LinkTarget.Unsupported("intent://x#y"), linkTarget("intent://x#y"))
    }

    @Test
    fun 닮은_글자와_앞이_사이트_이름이_아닌_주소는_실제_주소를_준다() {
        assertEquals(LinkTarget.Web("https://example.com/a", "https://example.com/a", false), linkTarget("https://example.com/a"))
        assertEquals(false, (linkTarget("https://한글.kr") as LinkTarget.Web).suspicious)
        assertEquals(true, (linkTarget("https://naver.comノlogin.evil.kr") as LinkTarget.Web).suspicious)
        // 첫 글자가 키릴 문자다.
        val lookalike = linkTarget("https://аpple.com/x") as LinkTarget.Web
        assertEquals("https://xn--pple-43d.com/x" to true, lookalike.address to lookalike.suspicious)
        val user = linkTarget("https://bank.example@evil.test/p") as LinkTarget.Web
        assertEquals("https://evil.test/p" to true, user.address to user.suspicious)
    }
}

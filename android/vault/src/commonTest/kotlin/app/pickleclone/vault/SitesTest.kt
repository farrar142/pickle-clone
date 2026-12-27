package app.pickleclone.vault

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class SitesTest {
    @Test
    fun `international names become punycode`() {
        assertEquals("xn--o39a.example", siteOf("https://WWW.가.example/a?b"))
        assertEquals("xn--bcher-kva.example", siteOf("Bücher.example"))
        // 분해해 친 글자도 같은 사이트다.
        assertEquals("xn--o39a.example", siteOf("\u1100\u1161.example"))
        assertEquals("example.com", siteOf("ｅｘａｍｐｌｅ。ｃｏｍ"))
        assertEquals("strasse.de", siteOf("straße.de"))
        assertEquals("example.com", siteOf("exam\u00ADple\u200D.com:8443"))
        assertEquals("xn--e1afmkfd.xn--p1ai", siteOf("пример.рф"))
        assertEquals("xn--4dbrk0ce.example", siteOf("ישראל.example"))
    }

    @Test
    fun `what is not a site is refused`() {
        listOf("", "localhost", "a..b", "ex ample.com", "가 나.example", "a_b.example", "☃.example", "aישראל.example", "가\u00A0.example", "192.0.2.1", "가".repeat(70) + ".example")
            .forEach { assertNull(siteOf(it), it) }
    }
}

package app.pickleclone.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class ContactLinkTest {
    private val base = "https://pickle.example.test"

    @Test
    fun 만든_링크를_읽는다() {
        assertEquals("$base/add/AB12", ContactLink.of("$base/", "AB12"))
        assertEquals("AB12", ContactLink.parse(ContactLink.of(base, "AB12"), base))
    }

    @Test
    fun 호스트의_퍼센트_인코딩은_받지_않고_쿼리의_비ASCII_는_받는다() {
        assertNull(ContactLink.parse("https://pickle%2Eexample.test/add/AB12", base))
        assertEquals("AB12", ContactLink.parse("$base/add/AB12?x=한글", base))
        // 사용자가 지은 ID(명세 16 §6).
        assertEquals("hana_01", ContactLink.parse("$base/add/hana_01", base))
    }

    @Test
    fun 다른_곳이나_다른_경로는_아니다() {
        for (url in listOf("https://other.example.test/add/AB12", "$base/add/", "$base/add/a-b", "$base/add/AB/12", "$base/join/AB12", "그냥 글")) {
            assertNull(ContactLink.parse(url, base), url)
        }
    }
}

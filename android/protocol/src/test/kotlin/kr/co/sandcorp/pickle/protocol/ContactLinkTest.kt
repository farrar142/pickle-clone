package kr.co.sandcorp.pickle.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ContactLinkTest {
    private val base = "https://pickle.example.test"

    @Test
    fun 만든_링크를_읽는다() {
        assertEquals("$base/add/AB12", ContactLink.of("$base/", "AB12"))
        assertEquals("AB12", ContactLink.parse(ContactLink.of(base, "AB12"), base))
    }

    @Test
    fun 다른_곳이나_다른_경로는_아니다() {
        for (url in listOf("https://other.example.test/add/AB12", "$base/add/", "$base/add/a-b", "$base/add/AB/12", "$base/join/AB12", "그냥 글")) {
            assertNull(url, ContactLink.parse(url, base))
        }
    }
}

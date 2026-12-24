package kr.co.sandcorp.pickle

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SelfServerTest {
    @Test
    fun 넣은_주소는_https_이고_포트를_안_적으면_8443() {
        assertEquals("https://192.0.2.10:8443/", SelfServer.parse(" 192.0.2.10 ").toString())
        assertEquals("https://192.0.2.10:9000/", SelfServer.parse("http://192.0.2.10:9000/app").toString())
        assertEquals("https://localhost/", SelfServer.parse("localhost:443").toString())
    }

    @Test
    fun 주소가_아니면_null() {
        for (bad in listOf("", "https://", "a b", "user@host", "host?x=1", "host:99999")) assertNull(bad, SelfServer.parse(bad))
    }
}

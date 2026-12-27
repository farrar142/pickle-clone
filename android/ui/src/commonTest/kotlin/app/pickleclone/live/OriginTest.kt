package app.pickleclone.live

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertNull

class OriginTest {
    private val live = originOf("https://live.example.test")

    @Test
    fun 같은_출처는_경로와_기본_포트가_달리_적혀도_같다() {
        for (url in listOf("https://live.example.test/s/#token", "https://live.example.test:443/s/", "HTTPS://LIVE.example.test/")) {
            assertEquals(live, originOf(url), url)
        }
    }

    @Test
    fun 다른_출처와_웹이_아닌_주소는_같지_않다() {
        for (url in listOf("http://live.example.test/s/", "https://live.example.test:8443/s/", "https://live.example.test.evil.test/", "https://live.example.test@evil.test/", "file:///etc/hosts", "javascript:alert(1)", "")) {
            assertNotEquals(live, originOf(url), url)
        }
        assertNull(originOf(""))
    }
}

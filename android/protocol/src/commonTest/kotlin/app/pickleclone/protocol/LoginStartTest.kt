package app.pickleclone.protocol

import kotlin.test.Test
import kotlin.test.assertEquals

class LoginStartTest {
    private fun platform(api: PickleApi) = Regex("[?&]platform=([^&]+)").find(api.startUrl("google", "challenge", null))?.groupValues?.get(1)

    @Test
    fun `로그인 시작에 앱의 플랫폼을 싣는다`() {
        assertEquals("ios", platform(PickleApi("https://pickle.example.com", platform = "ios")))
    }

    @Test
    fun `안드로이드는 플랫폼을 싣지 않는다`() {
        assertEquals(null, platform(PickleApi("https://pickle.example.com")))
    }
}

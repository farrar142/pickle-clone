package app.pickleclone

import org.junit.Assert.assertEquals
import org.junit.Test

class ServerConfigTest {
    @Test
    fun 기본_서버_주소와_헬스_경로() {
        assertEquals("https://pickle.example.com/healthz", ServerConfig.BASE_URL + ServerConfig.HEALTH_PATH)
    }

    @Test
    fun 저장소의_기본_앱_아이디는_중립_값이다() {
        assertEquals("app.pickleclone.android", BuildConfig.APPLICATION_ID)
    }
}

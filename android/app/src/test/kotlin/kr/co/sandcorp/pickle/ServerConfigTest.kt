package kr.co.sandcorp.pickle

import org.junit.Assert.assertEquals
import org.junit.Test

class ServerConfigTest {
    @Test
    fun 운영_서버_주소와_헬스_경로() {
        assertEquals("https://pickle.sandcorp.co.kr/healthz", ServerConfig.BASE_URL + ServerConfig.HEALTH_PATH)
    }

    @Test
    fun 앱_아이디가_고정돼_있다() {
        assertEquals("kr.co.sandcorp.pickle", BuildConfig.APPLICATION_ID)
    }
}

package app.pickleclone

import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EmailLoginTest {
    private val fake = FakeServer()
    private val h = Harness(fake)
    private val c = h.controller

    private val session = """"accessToken":"a","refreshToken":"r","expiresIn":900,"user":{"id":"u","name":"","onboardingStep":"terms"}"""

    @After
    fun tearDown() = fake.shutdown()

    private fun step() = (c.screen.value as Screen.Email).step

    private fun body(path: String) = fake.requests.last { it.path == path }.body.clone().readUtf8()

    @Test
    fun 가입은_코드와_비밀번호_뒤에_복구_코드를_보이고_저장했다고_해야_들어간다() = runBlocking {
        fake.on("POST", "/v1/auth/password/signup/start", """{"flowId":"f1"}""")
        fake.on("POST", "/v1/auth/password/signup/verify", """{"signupToken":"s1"}""")
        fake.on("POST", "/v1/auth/password/signup/complete", """{$session,"trustToken":"t1","recoveryCodes":["AAAA","BBBB"]}""")
        c.haveAccount()
        c.startSignup()
        c.sendSignupCode(" me@example.com ")
        assertEquals(EmailStep.SignupCode("me@example.com", "f1"), step())
        c.submitCode("123456")
        assertEquals(EmailStep.NewPassword("me@example.com", "s1"), step())
        c.choosePassword("correct horse battery")
        assertEquals(listOf("AAAA", "BBBB"), (step() as EmailStep.Recovery).codes)
        assertNull(h.store.load())
        assertEquals("t1", h.store.trustToken(fake.baseUrl))
        c.recoverySaved()
        assertEquals("a", h.store.load()?.accessToken)
        assertTrue(c.screen.value !is Screen.Email)
    }

    @Test
    fun 새_기기는_코드를_거치고_믿는_기기_토큰은_로그아웃에도_남는다() = runBlocking {
        fake.on("POST", "/v1/auth/password/login", """{"status":"device_code_required","flowId":"f2","mail":true}""")
        c.haveAccount()
        c.passwordLogin("me@example.com", "pw")
        assertEquals(EmailStep.DeviceCode("me@example.com", "f2", mail = true), step())

        fake.on("POST", "/v1/auth/password/login/verify", """{"error":{"code":"code_invalid","message":"코드가 맞지 않아요"}}""", 400)
        c.submitCode("000000")
        assertEquals("코드가 맞지 않아요", (c.screen.value as Screen.Email).error?.message)

        fake.on("POST", "/v1/auth/password/login/verify", """{$session,"trustToken":"t2"}""")
        c.submitCode(" AAAA ", recovery = true)
        assertTrue(body("/v1/auth/password/login/verify").contains(""""recoveryCode":"AAAA""""))
        assertEquals("a", h.store.load()?.accessToken)
        h.store.clear()
        assertEquals("t2", h.store.trustToken(fake.baseUrl))
        assertNull(h.store.trustToken("https://other.example.com/"))
    }

    @Test
    fun 재설정은_코드와_새_비밀번호를_보내고_새_복구_코드를_보인다() = runBlocking {
        fake.on("POST", "/v1/auth/password/reset/start", """{"flowId":"f3","mail":true}""")
        fake.on("POST", "/v1/auth/password/reset/complete", """{$session,"trustToken":"t3","recoveryCodes":["CCCC"],"keyTaken":true}""")
        c.haveAccount()
        c.startReset()
        c.sendResetCode("me@example.com")
        assertEquals(EmailStep.Reset("me@example.com", "f3", mail = true), step())
        c.resetPassword("123456", "another long password", recovery = false)
        assertTrue(body("/v1/auth/password/reset/complete").contains(""""flowId":"f3""""))
        assertEquals(listOf("CCCC"), (step() as EmailStep.Recovery).codes)
        assertTrue((step() as EmailStep.Recovery).keyTaken)
        assertEquals("t3", h.store.trustToken(fake.baseUrl))
    }

    @Test
    fun 틀린_비밀번호와_닿지_않는_서버는_로그인_화면에_남는다() = runBlocking {
        fake.on("POST", "/v1/auth/password/login", """{"error":{"code":"credentials_invalid","message":"이메일이나 비밀번호가 맞지 않아요"}}""", 401)
        c.haveAccount()
        c.passwordLogin("me@example.com", "pw")
        assertEquals("이메일이나 비밀번호가 맞지 않아요", (c.screen.value as Screen.Login).emailError?.message)
        fake.drop("POST", "/v1/auth/password/login")
        c.passwordLogin("me@example.com", "pw")
        assertNull((c.screen.value as Screen.Login).emailError!!.message)
    }
}

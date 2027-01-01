package app.pickleclone

import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneLoginTest {
    private val fake = FakeServer()
    private val h = Harness(fake)
    private val c = h.controller

    @After
    fun tearDown() = fake.shutdown()

    private fun screen() = c.screen.value as Screen.Phone

    private fun body(path: String) = fake.requests.last { it.path == path }.body.clone().readUtf8()

    private suspend fun askCode() {
        fake.on("POST", "/v1/auth/phone/codes", """{"codeId":"c1","expiresIn":300,"resendIn":60}""")
        c.haveAccount()
        c.startPhone()
        c.sendPhoneLoginCode(" 010-1234-5678 ", "82")
    }

    @Test
    fun 서버가_켠_전화번호_로그인의_나라를_읽는다() = runBlocking {
        fake.on("GET", "/v1/auth/methods", """{"methods":[{"type":"oidc","buttons":[]},{"type":"phone","countries":["82","1"]}]}""")
        c.loadLoginWays()
        assertEquals(listOf("82", "1"), (c.loginWays.value as LoginWays.Known).phone)
    }

    @Test
    fun 번호로_코드를_받아_넣으면_들어가고_뒤로는_번호_단계다() = runBlocking {
        askCode()
        assertEquals("c1", screen().codeId)
        assertTrue(body("/v1/auth/phone/codes").contains(""""number":"010-1234-5678""""))
        c.leavePhone()
        assertEquals(null, screen().codeId)
        c.sendPhoneLoginCode("01012345678", "82")
        fake.on("POST", "/v1/auth/phone/login", """{"accessToken":"a","refreshToken":"r","expiresIn":900,"user":{"id":"u","name":"","onboardingStep":"terms"}}""")
        c.submitPhoneCode("123456")
        assertTrue(body("/v1/auth/phone/login").contains(""""mfa":true"""))
        assertEquals("a", h.store.load()?.accessToken)
    }

    @Test
    fun 계정이_없고_초대도_없으면_초대_코드부터_받는다() = runBlocking {
        askCode()
        fake.on("POST", "/v1/auth/phone/login", """{"error":{"code":"invite_required","message":"초대 코드가 필요해요."}}""", 403)
        c.submitPhoneCode("123456")
        assertEquals(Screen.Invite(error = UiError.InviteRequired), c.screen.value)
    }

    @Test
    fun 남은_2단계_수단이_없으면_복구_코드_화면으로_연다() = runBlocking {
        askCode()
        fake.on("POST", "/v1/auth/phone/login", """{"status":"mfa_required","mfa":{"token":"t","methods":[],"defaultMethod":"totp"}}""")
        c.submitPhoneCode("123456")
        assertEquals(MfaStep.Backup, (c.screen.value as Screen.Mfa).step)
    }

    @Test
    fun 기기_확인_값은_스토어_설치와_변조_여부로_정한다() {
        assertEquals("stub:ok", verdictOf(tampered = false, installer = "com.android.vending"))
        assertEquals("stub:not_store", verdictOf(tampered = false, installer = null))
        assertEquals("stub:untrusted", verdictOf(tampered = true, installer = "com.android.vending"))
    }
}

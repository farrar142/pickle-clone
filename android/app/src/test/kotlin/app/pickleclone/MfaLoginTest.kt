package app.pickleclone

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MfaLoginTest {
    private val fake = FakeServer()
    private val h = Harness(fake)
    private val c = h.controller

    private val session = """"accessToken":"a","refreshToken":"r","expiresIn":900,"user":{"id":"u","name":"","onboardingStep":"terms"}"""
    private val challenge = """{"status":"mfa_required","mfa":{"token":"m1","methods":["totp"],"defaultMethod":"totp"}}"""

    @After
    fun tearDown() = fake.shutdown()

    private fun screen() = c.screen.value as Screen.Mfa

    private fun body(path: String) = fake.requests.last { it.path == path }.body.clone().readUtf8()

    private fun passwordLogin() = runBlocking {
        fake.on("POST", "/v1/auth/password/login", challenge)
        c.haveAccount()
        c.passwordLogin("me@example.com", "pw")
    }

    @Test
    fun 두_번째_단계를_통과해야_세션이_생긴다() = runBlocking {
        passwordLogin()
        assertTrue(body("/v1/auth/password/login").contains(""""mfa":true"""))
        assertEquals(MfaStep.Totp, screen().step)
        assertNull(h.store.load())

        fake.on("POST", "/v1/auth/mfa/verify", """{"error":{"code":"code_invalid","message":"코드가 맞지 않아요"}}""", 400)
        c.mfaSubmit("000000")
        assertEquals("코드가 맞지 않아요", screen().error?.message)

        fake.on("POST", "/v1/auth/mfa/verify", """{$session}""")
        c.mfaChoose(MfaStep.Backup)
        c.mfaSubmit(" AAAA-BBBB ")
        assertTrue(body("/v1/auth/mfa/verify").contains(""""backupCode":"AAAA-BBBB""""))
        assertEquals("a", h.store.load()?.accessToken)
    }

    @Test
    fun 다른_기기의_승인을_기다리고_지난_시도는_로그인_화면으로_간다() = runBlocking {
        passwordLogin()
        fake.on("POST", "/v1/auth/mfa/approval", "{}")
        c.mfaChoose(MfaStep.Approval)
        fake.on("POST", "/v1/auth/mfa/approval/result", """{"status":"pending"}""")
        c.mfaPoll()
        assertEquals(MfaStep.Approval, screen().step)
        fake.on("POST", "/v1/auth/mfa/approval/result", """{"status":"denied"}""")
        c.mfaPoll()
        assertTrue(screen().denied)

        fake.on("POST", "/v1/auth/mfa/verify", """{"error":{"code":"mfa_expired","message":"x"}}""", 410)
        c.mfaChoose(MfaStep.Totp)
        c.mfaSubmit("000000")
        assertEquals(UiError.LoginExpired, (c.screen.value as Screen.Login).error)
    }

    @Test
    fun 승인_요청을_못_보내면_있던_길로_돌아간다() = runBlocking {
        passwordLogin()
        fake.on("POST", "/v1/auth/mfa/approval", """{"error":{"code":"rate_limited","message":"잠시 뒤에 다시 해 주세요"}}""", 429)
        c.mfaChoose(MfaStep.Approval)
        assertEquals(MfaStep.Totp, screen().step)
        assertEquals("잠시 뒤에 다시 해 주세요", screen().error?.message)
    }

    @Test
    fun 취소한_뒤_늦게_온_답은_화면을_덮지_않는다() = runBlocking {
        passwordLogin()
        fake.on("POST", "/v1/auth/mfa/cancel", "{}", 204)
        fake.handler = { r ->
            if (r.path != "/v1/auth/mfa/verify") {
                null
            } else {
                runBlocking { c.mfaCancel() }
                MockResponse().setResponseCode(400).setHeader("content-type", "application/json").setBody("""{"error":{"code":"code_invalid","message":"x"}}""")
            }
        }
        c.mfaSubmit("000000")
        assertTrue(c.screen.value is Screen.Login)
    }

    @Test
    fun 인증_앱을_켠_답을_받지_못하면_상태를_다시_읽고_새_복구_코드를_안내한다() = runBlocking {
        passwordLogin()
        fake.on("POST", "/v1/auth/mfa/verify", """{$session}""")
        c.mfaSubmit("123456")
        fake.on("POST", "/v1/mfa/totp", """{"secret":"S","uri":"otpauth://totp/x"}""")
        c.twoStep.startTotp()
        fake.drop("POST", "/v1/mfa/totp/confirm")
        fake.on("GET", "/v1/mfa", """{"totp":true,"sms":false,"smsAvailable":false,"defaultMethod":"totp","backupCodesLeft":10,"passkeys":null}""")
        c.twoStep.confirmTotp("123456")
        val state = c.twoStep.state.value
        assertNull(state.setup)
        assertNull(state.error)
        assertTrue(state.codesLost)
    }

    @Test
    fun 패스키_로그인은_두_번째_단계_없이_들어간다() = runBlocking {
        fake.on("POST", "/v1/auth/passkey/options", """{"flowId":"p1","options":{"challenge":"abc","rpId":"localhost"}}""")
        fake.on("POST", "/v1/auth/passkey/login", """{$session}""")
        c.haveAccount()
        var asked: String? = null
        c.passkeyLogin(object : Passkeys {
            override suspend fun create(optionsJson: String) = null

            override suspend fun get(optionsJson: String): String {
                asked = optionsJson
                return """{"id":"cred"}"""
            }
        })
        assertTrue(asked!!.contains(""""challenge":"abc""""))
        assertTrue(body("/v1/auth/passkey/login").contains(""""flowId":"p1""""))
        assertEquals("a", h.store.load()?.accessToken)
    }
}

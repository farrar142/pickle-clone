package app.pickleclone

import app.pickleclone.protocol.StoredSession
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AccountLoginTest {
    private val fake = FakeServer()
    private val h = Harness(fake)
    private val login = h.controller.accountLogin

    @After
    fun tearDown() = fake.shutdown()

    private fun body(path: String) = fake.requests.last { it.path == path }.body.clone().readUtf8()

    private fun status(email: String?) =
        fake.on("GET", "/v1/auth/password/status", """{"email":${email?.let { "\"$it\"" }},"recoveryCodesLeft":2}""")

    private fun signedIn() = h.store.save(StoredSession("a1", "r1", "u1"))

    @Test
    fun 이메일_로그인이_없는_서버에는_줄이_없다() = runBlocking {
        signedIn()
        fake.on("GET", "/v1/auth/password/status", """{"error":{"code":"not_found","message":"없어요"}}""", 404)
        login.refresh()
        assertNull(login.state.value.status)
    }

    @Test
    fun 비밀번호를_바꾸면_새_복구_코드를_보이고_믿는_기기_토큰을_새로_둔다() = runBlocking {
        signedIn()
        status("me@example.com")
        fake.on("POST", "/v1/auth/password/change", """{"trustToken":"t9","recoveryCodes":["AAAA"]}""")
        login.open(AccountStep.ChangePassword)
        login.changePassword("old long password", "new long password")
        assertTrue(body("/v1/auth/password/change").contains(""""currentPassword":"old long password""""))
        assertEquals(AccountStep.Codes(listOf("AAAA")), login.state.value.step)
        assertEquals("t9", h.store.trustToken(fake.baseUrl))
        assertEquals(2, login.state.value.status?.recoveryCodesLeft)
    }

    @Test
    fun 추가는_오래된_로그인이면_다시_로그인을_권하고_코드와_비밀번호로_끝난다() = runBlocking {
        signedIn()
        status(null)
        fake.on("POST", "/v1/auth/password/add", """{"error":{"code":"reauth_required","message":"다시 로그인해 주세요."}}""", 403)
        login.refresh()
        login.open(AccountStep.AddAddress)
        login.sendAddCode("me@example.com")
        assertTrue(login.state.value.reauth)
        assertEquals(AccountStep.AddAddress, login.state.value.step)

        fake.on("POST", "/v1/auth/password/add", """{"flowId":"f1"}""")
        fake.on("POST", "/v1/auth/password/add/verify", """{"trustToken":"t1","recoveryCodes":["BBBB"]}""")
        login.sendAddCode(" me@example.com ")
        login.add("1234 5678", "a long password")
        assertTrue(body("/v1/auth/password/add/verify").contains(""""code":"12345678""""))
        assertEquals(AccountStep.Codes(listOf("BBBB")), login.state.value.step)
    }
}

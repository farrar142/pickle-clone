package app.pickleclone

import app.pickleclone.protocol.AuthMethodsResponse
import app.pickleclone.protocol.LoginButton
import app.pickleclone.protocol.WireJson
import org.junit.Assert.assertEquals
import org.junit.Test

class LoginWaysTest {
    private fun ways(json: String) = LoginWays.of(WireJson.decodeFromString<AuthMethodsResponse>(json))

    private val oidc = ways("""{"methods":[{"type":"oidc","buttons":[{"id":"google","label":"Google로 계속하기"}]}]}""")
    private val code = ways("""{"methods":[{"type":"code"}]}""")
    private val both = ways("""{"methods":[{"type":"password","signup":true,"inviteRequired":true},{"type":"code"},{"type":"later"}]}""")

    @Test
    fun 서버의_답에서_버튼과_방식을_읽고_모르는_방식은_버린다() {
        assertEquals(LoginWays.Known(listOf(LoginButton("google", "Google로 계속하기")), password = false, code = false), oidc)
        assertEquals(LoginWays.Known(emptyList(), password = true, code = true, signup = true, inviteRequired = true), both)
    }

    @Test
    fun 못_읽었거나_옛_서버면_빌드의_원래_화면() {
        for (useCode in listOf(false, true)) {
            assertEquals(SignInView.Invite, signInView(LoginWays.Default, invite = true, useCode, self = false))
            assertEquals(SignInView.Login, signInView(LoginWays.Default, invite = false, useCode, self = false))
            assertEquals(SignInView.CodeOnly, signInView(LoginWays.Default, invite = true, useCode, self = true))
        }
        assertEquals(SignInView.Failed, signInView(LoginWays.Unreadable, invite = true, useCode = false, self = false))
    }

    @Test
    fun 접속_코드만_켠_서버는_초대_없이_코드_화면() {
        assertEquals(SignInView.CodeOnly, signInView(code, invite = true, useCode = false, self = false))
        assertEquals(SignInView.CodeOnly, signInView(code, invite = false, useCode = false, self = true))
    }

    @Test
    fun 접속_코드와_다른_방식이_함께면_누른_뒤에_코드_화면() {
        assertEquals(SignInView.Invite, signInView(both, invite = true, useCode = false, self = true))
        assertEquals(SignInView.Code, signInView(both, invite = false, useCode = true, self = false))
        assertEquals(SignInView.Invite, signInView(oidc, invite = true, useCode = true, self = false))
    }
}

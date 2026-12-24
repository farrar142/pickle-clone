package app.pickleclone

import app.pickleclone.protocol.AuthMethodsResponse
import app.pickleclone.protocol.LoginButton
import app.pickleclone.protocol.WireJson
import org.junit.Assert.assertEquals
import org.junit.Test

class LoginWaysTest {
    private fun ways(json: String) = LoginWays.of(WireJson.decodeFromString<AuthMethodsResponse>(json))

    private val oidc = ways("""{"methods":[{"type":"oidc","buttons":[{"id":"google","label":"Google로 계속하기"}]}]}""")
    private val both = ways("""{"methods":[{"type":"password","signup":true,"inviteRequired":true},{"type":"later"}]}""")

    @Test
    fun 서버의_답에서_버튼과_방식을_읽고_모르는_방식은_버린다() {
        assertEquals(LoginWays.Known(listOf(LoginButton("google", "Google로 계속하기")), password = false), oidc)
        assertEquals(LoginWays.Known(emptyList(), password = true, signup = true, inviteRequired = true), both)
    }

    @Test
    fun 못_읽었거나_옛_서버면_빌드의_원래_화면() {
        assertEquals(SignInView.Invite, signInView(LoginWays.Default, invite = true))
        assertEquals(SignInView.Login, signInView(LoginWays.Default, invite = false))
        assertEquals(SignInView.Failed, signInView(LoginWays.Unreadable, invite = true))
    }
}

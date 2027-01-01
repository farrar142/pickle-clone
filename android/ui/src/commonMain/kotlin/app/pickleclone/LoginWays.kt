package app.pickleclone

import app.pickleclone.protocol.AuthMethodsResponse
import app.pickleclone.protocol.LoginButton

/** 이 서버에 들어가는 방법(`GET /v1/auth/methods`). */
sealed interface LoginWays {
    /** 아직 못 읽었거나 이 경로가 없는 옛 서버: 빌드의 원래 화면. */
    data object Default : LoginWays

    data object Unreadable : LoginWays

    data class Known(
        val buttons: List<LoginButton>,
        val password: Boolean,
        val signup: Boolean = false,
        val inviteRequired: Boolean = false,
        val passkey: Boolean = false,
        /** 전화번호 로그인이 문자를 보내는 국가 번호. 비면 꺼진 서버다. */
        val phone: List<String> = emptyList(),
        /** 가입 대기 신청을 받는 서버. */
        val waitlist: Boolean = false,
        /** 가입을 받는 나라. 비면 가리지 않는다. */
        val signupCountries: List<String> = emptyList(),
        val waitlistDays: Int? = null,
    ) : LoginWays

    companion object {
        fun of(response: AuthMethodsResponse) = Known(
            buttons = response.methods.filter { it.type == "oidc" }.flatMap { it.buttons },
            password = response.methods.any { it.type == "password" },
            signup = response.methods.any { it.type == "password" && it.signup },
            inviteRequired = response.methods.any { it.type == "password" && it.inviteRequired },
            passkey = response.passkey,
            phone = response.methods.firstOrNull { it.type == "phone" }?.countries.orEmpty(),
            waitlist = response.waitlist,
            signupCountries = response.signupCountries,
            waitlistDays = response.waitlistDays,
        )
    }
}

/** 로그인 전에 보일 화면. */
enum class SignInView { Failed, Invite, Login }

/** `invite` 는 초대 코드 단계인가. */
fun signInView(ways: LoginWays, invite: Boolean): SignInView = when {
    ways == LoginWays.Unreadable -> SignInView.Failed
    invite -> SignInView.Invite
    else -> SignInView.Login
}

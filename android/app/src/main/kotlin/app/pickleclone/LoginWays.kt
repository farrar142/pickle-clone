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
        val code: Boolean,
        val signup: Boolean = false,
        val inviteRequired: Boolean = false,
    ) : LoginWays

    companion object {
        fun of(response: AuthMethodsResponse) = Known(
            buttons = response.methods.filter { it.type == "oidc" }.flatMap { it.buttons },
            password = response.methods.any { it.type == "password" },
            code = response.methods.any { it.type == "code" },
            signup = response.methods.any { it.type == "password" && it.signup },
            inviteRequired = response.methods.any { it.type == "password" && it.inviteRequired },
        )
    }
}

/** 로그인 전에 보일 화면. */
enum class SignInView { Failed, CodeOnly, Code, Invite, Login }

/**
 * `invite` 는 초대 코드 단계인가, `useCode` 는 「접속 코드로 들어가기」를 눌렀는가, `self` 는 접속 코드가 원래 화면인 빌드인가.
 */
fun signInView(ways: LoginWays, invite: Boolean, useCode: Boolean, self: Boolean): SignInView {
    val known = ways as? LoginWays.Known
    return when {
        ways == LoginWays.Unreadable -> SignInView.Failed
        known == null && self -> SignInView.CodeOnly
        known != null && known.code && !known.password && known.buttons.isEmpty() -> SignInView.CodeOnly
        useCode && known?.code == true -> SignInView.Code
        invite -> SignInView.Invite
        else -> SignInView.Login
    }
}

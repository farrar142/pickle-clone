package app.pickleclone.protocol

import kotlinx.serialization.Serializable

/** `GET /v1/auth/methods`. 모르는 `type` 과 칸은 버린다. */
@Serializable
data class AuthMethodsResponse(val methods: List<AuthMethod>, val passkey: Boolean = false, val waitlist: Boolean = false, val signupCountries: List<String> = emptyList(), val waitlistDays: Int? = null)

@Serializable
data class AuthMethod(
    val type: String,
    val buttons: List<LoginButton> = emptyList(),
    val signup: Boolean = false,
    val inviteRequired: Boolean = false,
    /** `phone` 이 문자를 보내는 국가 번호. */
    val countries: List<String> = emptyList(),
)

/** 외부 로그인 버튼 하나. `id` 는 `/auth/start?provider=` 에 그대로 넣는다. */
@Serializable
data class LoginButton(val id: String, val label: String)

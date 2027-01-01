package app.pickleclone.protocol

import kotlinx.serialization.Serializable

/** `GET /v1/auth/methods`. 모르는 `type` 과 칸은 버린다. */
@Serializable
data class AuthMethodsResponse(val methods: List<AuthMethod>, val passkey: Boolean = false)

@Serializable
data class AuthMethod(
    val type: String,
    val buttons: List<LoginButton> = emptyList(),
    val signup: Boolean = false,
    val inviteRequired: Boolean = false,
)

/** 외부 로그인 버튼 하나. `id` 는 `/auth/start?provider=` 에 그대로 넣는다. */
@Serializable
data class LoginButton(val id: String, val label: String)

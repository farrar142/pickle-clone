package app.pickleclone.protocol

import kotlinx.serialization.Serializable

/** 자체 로그인(명세 09 §5)의 요청. 쓰지 않는 칸은 보내지 않는다. */
@Serializable
data class PasswordRequest(
    val device: Device,
    val email: String? = null,
    val password: String? = null,
    val inviteToken: String? = null,
    val trustToken: String? = null,
    val flowId: String? = null,
    val code: String? = null,
    val recoveryCode: String? = null,
    val signupToken: String? = null,
    val currentPassword: String? = null,
    /** 이 앱은 2단계 화면을 갖고 있다. */
    val mfa: Boolean? = null,
)

/** `POST /v1/auth/phone/codes`. */
@Serializable
data class PhoneLoginCodeRequest(val number: String, val country: String, val device: Device)

/** `POST /v1/auth/phone/login`(명세 21 §16.27). 답은 [PasswordResponse] 꼴이다. */
@Serializable
data class PhoneLoginRequest(
    val codeId: String,
    val code: String,
    val number: String,
    val country: String,
    val device: Device,
    val inviteToken: String? = null,
    val mfa: Boolean? = null,
)

/** 자체 로그인의 답. 길마다 채워지는 칸이 다르다. */
@Serializable
data class PasswordResponse(
    val flowId: String? = null,
    val signupToken: String? = null,
    /** `device_code_required` 면 메일 코드가 더 필요하다. */
    val status: String? = null,
    /** 코드 메일을 보냈는가. */
    val mail: Boolean = true,
    val accessToken: String? = null,
    val refreshToken: String? = null,
    val expiresIn: Int = 0,
    val user: UserSummary? = null,
    val trustToken: String? = null,
    val recoveryCodes: List<String> = emptyList(),
    /** 재설정 답: 보관함 키를 다른 기기에 옮긴 적이 있다. */
    val keyTaken: Boolean = false,
    /** `status` 가 `mfa_required` 면 2단계가 남았다. */
    val mfa: MfaChallenge? = null,
) {
    fun session(): RedeemResponse? = if (accessToken != null && refreshToken != null && user != null) RedeemResponse(accessToken, refreshToken, expiresIn, user) else null
}

/** 로그인한 계정의 이메일 로그인. `email` 이 null 이면 아직 없다. */
@Serializable
data class PasswordStatus(val email: String? = null, val recoveryCodesLeft: Int = 0)

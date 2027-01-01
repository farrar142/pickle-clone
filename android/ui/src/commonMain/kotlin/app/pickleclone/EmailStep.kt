package app.pickleclone

import app.pickleclone.protocol.MfaChallenge
import app.pickleclone.protocol.RedeemResponse

/** 이메일 가입·새 기기 확인의 한 단계(명세 09 §5). */
sealed interface EmailStep {
    /** 가입할 주소를 넣는다. */
    data object Address : EmailStep

    data class SignupCode(val email: String, val flowId: String) : EmailStep

    data class NewPassword(val email: String, val signupToken: String) : EmailStep

    /** 새 기기: 메일 코드나 복구 코드. `mail` 이 false 면 메일을 보내지 못했다. */
    data class DeviceCode(val email: String, val flowId: String, val mail: Boolean) : EmailStep

    /** 「비밀번호를 잊었어요」: 주소를 넣는다. */
    data object ResetAddress : EmailStep

    /** 메일 코드나 복구 코드와 새 비밀번호. */
    data class Reset(val email: String, val flowId: String, val mail: Boolean) : EmailStep

    /** 가입·재설정 직후 한 번만 보이는 복구 코드. 「저장했어요」를 누르면 [session] 으로 들어가거나 [mfa] 의 2단계로 간다. */
    data class Recovery(val codes: List<String>, val session: RedeemResponse?, val keyTaken: Boolean = false, val mfa: MfaChallenge? = null) : EmailStep
}

/** 서버가 준 글. null 이면 서버에 닿지 못했다. */
data class EmailError(val message: String?)

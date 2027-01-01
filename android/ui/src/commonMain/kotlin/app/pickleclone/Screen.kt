package app.pickleclone

import app.pickleclone.protocol.MfaChallenge

/** 화면에 띄울 오류. 문구는 UI 가 strings.xml 에서 고른다. */
enum class UiError {
    InviteInvalid,
    InviteUsed,
    InviteClosed,
    RateLimited,
    Network,
    InviteRequired,
    AccessDenied,
    LoginExpired,
    LoginFailed,
    InvalidProfile,
    InvalidPickleName,
    SaveFailed,
    /** 만 나이가 모자란다(명세 16 §6). */
    Underage,
    /** 쓸 수 없는 말이 든 이름. */
    Offensive,
}

/** 「계정 삭제」를 보낸 결과. */
enum class DeleteOutcome {
    Accepted,

    /** 5분 안의 로그인이 필요하다. */
    Reauth,
    NameMismatch,
    Failed,
}

sealed interface Screen {
    data object Loading : Screen

    /** `code` 는 초대 링크로 받아 칸에 채울 코드. */
    data class Invite(val error: UiError? = null, val busy: Boolean = false, val code: String? = null, val deleted: Boolean = false) : Screen

    /** `inviteToken` 이 없으면 「이미 가입했어요」로 들어온 로그인. */
    data class Login(val inviteToken: String?, val error: UiError? = null, val busy: Boolean = false, val emailError: EmailError? = null) : Screen

    /** 이메일 가입·새 기기 확인(명세 09 §5). */
    data class Email(val inviteToken: String?, val step: EmailStep, val busy: Boolean = false, val error: EmailError? = null) : Screen

    /** 전화번호 가입·로그인(명세 21 §16.27). `codeId` 가 있으면 코드를 넣는 단계다. */
    data class Phone(val inviteToken: String?, val number: String = "", val country: String = "82", val codeId: String? = null, val busy: Boolean = false, val error: EmailError? = null, val waitlist: Boolean = false) : Screen

    /** 2단계 인증(명세 21 §16.25). `denied` 는 다른 기기가 로그인 요청을 거절한 것이다. */
    data class Mfa(val inviteToken: String?, val challenge: MfaChallenge, val step: MfaStep, val busy: Boolean = false, val error: EmailError? = null, val denied: Boolean = false) : Screen

    data class Terms(val error: UiError? = null, val busy: Boolean = false) : Screen

    data class Profile(val error: UiError? = null, val busy: Boolean = false, val minAge: Int? = null) : Screen

    data class PickleName(val error: UiError? = null, val busy: Boolean = false) : Screen

    /** 「○○를 세팅하는 중이에요」. 서버가 끝나면(pickle.ready 또는 /v1/me 의 pickle.readyAt) 채팅으로 넘어간다. */
    data class Setting(val pickleName: String) : Screen

    /** 피클 이름을 지은 뒤 이 자리에서 한 번만 보이는 단계. 앱을 다시 켜면 나오지 않는다. */
    data class Welcome(val step: WelcomeStep, val pickleName: String, val inviter: String? = null) : Screen

    /** 세션은 있는데 서버에 닿지 못했다. 실시간 연결이 붙으면(또는 「다시 시도」) 서버 단계로 이어 간다. */
    data object Offline : Screen

    /** 온보딩이 끝났다(세팅 이후). */
    data class Chat(val pickleName: String?) : Screen
}

/** 가입 흐름의 뒤쪽. 모두 건너뛸 수 있다. */
enum class WelcomeStep { Look, Intro, Inviter, Contacts, Location }

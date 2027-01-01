package app.pickleclone.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** 서버가 새 필드를 더해도 깨지지 않게 모르는 키는 버린다. */
val WireJson = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    encodeDefaults = true
}

@Serializable
data class Device(val id: String, val model: String, val appVersion: String)

@Serializable
data class InviteCheckRequest(val code: String)

@Serializable
data class InviteCheckResponse(val inviteToken: String, val inviterContactId: String? = null)

@Serializable
data class RedeemRequest(val ticket: String, val appVerifier: String, val device: Device, val mfa: Boolean? = null)

@Serializable
data class RefreshRequest(val refreshToken: String)

@Serializable
data class PushTokenRequest(val fcmToken: String, val taskProgress: Boolean = false, val platform: String? = null)

@Serializable
data class AppVersionRequest(val appVersion: String, val platform: String? = null)

@Serializable
data class LiveActivityRequest(val key: String, val token: String)

@Serializable
data class UserSummary(val id: String, val name: String? = null, val onboardingStep: String)

@Serializable
data class RedeemResponse(
    val accessToken: String,
    val refreshToken: String,
    val expiresIn: Int = 0,
    val user: UserSummary,
)

@Serializable
data class TokenPair(val accessToken: String, val refreshToken: String, val expiresIn: Int = 0)

@Serializable
data class ApiErrorBody(val code: String, val message: String = "", val currentStep: String? = null, val minAge: Int? = null, val retryAfterSeconds: Int? = null)

@Serializable
data class ErrorEnvelope(val error: ApiErrorBody)

@Serializable
data class MeUser(
    val id: String,
    val name: String? = null,
    val birthDate: String? = null,
    val country: String? = null,
    /** null 이면 값을 바꾸는 API 가 없는 옛 서버다. */
    val birthLocked: Boolean? = null,
)

@Serializable
data class MePickle(val name: String? = null, val autonomy: String? = null, val readyAt: String? = null, val speechStyle: String? = null, val look: PickleLook? = null)

@Serializable
/** `notifyAll` 이 null 이면 전체 끄기와 문제 신고가 없는 옛 서버다. */
data class MeSettings(val notifyTaskDone: Boolean = true, val notifyPeer: Boolean? = null, val notifyAll: Boolean? = null, val notifyProgress: Boolean? = null, val notifyFriendRequest: Boolean? = null, val notifyFriendAccept: Boolean? = null, val notifyChat: Boolean? = null, val marketing: Boolean? = null, val notifyQuiet: Boolean? = null, val quietFrom: Int? = null, val quietTo: Int? = null)

@Serializable
data class MeResponse(val user: MeUser, val pickle: MePickle? = null, val onboardingStep: String, val settings: MeSettings = MeSettings(), val feedbackEmail: String? = null, val accountDeletion: Boolean = false, val storeReview: Boolean = false)

/** `GET /v1/app-version`. `minVersion` 이 null 이면 업데이트를 요구하지 않는다. */
@Serializable
data class AppVersionPolicy(val minVersion: String? = null, val updateUrl: String? = null)

/** `GET /v1/account/suspension`. 정지된 계정도 읽는다. [reason] 은 운영자가 적은 글이고 [accountDeletion] 은 서버가 계정 삭제를 켰는가. */
@Serializable
data class AccountSuspension(val suspended: Boolean = false, val reason: String? = null, val accountDeletion: Boolean = false)

@Serializable
data class NotificationSettings(val marketing: Boolean? = null, val taskDone: Boolean? = null, val peer: Boolean? = null, val all: Boolean? = null, val progress: Boolean? = null, val friendRequest: Boolean? = null, val friendAccept: Boolean? = null, val chat: Boolean? = null, val quiet: Boolean? = null, val quietFrom: Int? = null, val quietTo: Int? = null)

/** 알림에서 보낸 답장(`POST /v1/messages`). */
@Serializable
data class ReplyRequest(val text: String, val clientId: String)

/** 조용한 시간(사용자 시간대의 시, 0~23). */
data class QuietHours(val on: Boolean, val from: Int, val to: Int)

/** `POST /v1/reports`. `messageText` 는 말풍선에서 열고 체크한 때만 채운다. */
@Serializable
data class ReportRequest(
    val kind: String,
    val body: String,
    val messageText: String? = null,
    val appVersion: String? = null,
    val os: String? = null,
    val model: String? = null,
    /** 올려 둔 스크린샷·녹화의 첨부 id. */
    val attachments: List<String> = emptyList(),
)

@Serializable
data class AutonomyRequest(val autonomy: String)

@Serializable
data class TermsRequest(val termsVersion: String, val marketing: Boolean = false)

@Serializable
data class WaitlistRequest(val codeId: String, val code: String, val number: String, val country: String)

@Serializable
data class InviterRequest(val contactId: String)

@Serializable
data class InviterContact(val alias: String)

/** 대기 신청을 거둘 때 쓰는 값. */
@Serializable
data class WaitlistTicket(val token: String)

@Serializable
data class ProfileRequest(val name: String, val birthDate: String, val country: String? = null)

@Serializable
data class PickleNameRequest(val name: String)

@Serializable
data class StepResponse(val onboardingStep: String)

/** `users.onboarding_step` 값과 순서. */
object OnboardingStep {
    const val TERMS = "terms"
    const val PROFILE = "profile"
    const val PICKLE_NAME = "pickle_name"
    const val SETTING = "setting"
    const val AUTONOMY = "autonomy"
    const val DONE = "done"
}

/** 로그인된 기기 한 줄(`GET /v1/devices`). */
@Serializable
data class LoggedInDevice(
    val id: String,
    val model: String? = null,
    val appVersion: String? = null,
    val lastSeenAt: String? = null,
    val current: Boolean = false,
    /** 이 기기에서 로그아웃시킬 수 있다. 알리지 않는 서버에는 그 길이 없다. */
    val removable: Boolean = false,
)

/** `GET /v1/account/security`(명세 21 §16.26). */
@Serializable
data class AccountSecurity(val unlockCheckDays: Int = 30, val screenLockRequired: Boolean = false)

@Serializable
data class DevicesResponse(val items: List<LoggedInDevice>)

/** 보관함 파일 한 줄(`/v1/artifacts`, `artifact.created`). */
@Serializable
data class Artifact(
    val id: String,
    val taskId: String? = null,
    val name: String,
    val mime: String = "text/markdown",
    val size: Long = 0,
    val createdAt: String = "",
    /** 「채팅에서 보기」가 여는 말의 번호. 목록에만 온다. */
    val messageSeq: Long? = null,
    /** 파일 검사 결과(`clean`·`flagged`). 없으면 검사하지 않은 파일이다. */
    val scan: String? = null,
    /** 브라우저에서 받거나 찍은 파일의 사이트 주소. */
    val source: String? = null,
)

@Serializable
data class ArtifactsPage(val items: List<Artifact>, val next: String? = null)

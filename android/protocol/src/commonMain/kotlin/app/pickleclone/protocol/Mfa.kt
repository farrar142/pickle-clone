package app.pickleclone.protocol

import io.ktor.http.HttpMethod
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonElement

/** 로그인 답에 온 2단계(명세 21 §16.25). `token` 은 이 로그인에만 쓴다. */
@Serializable
data class MfaChallenge(val token: String, val methods: List<String> = emptyList(), val defaultMethod: String = "totp")

@Serializable
data class MfaRequest(val token: String, val device: Device, val code: String? = null, val backupCode: String? = null)

@Serializable
data class MfaStatus(
    val totp: Boolean = false,
    val sms: Boolean = false,
    val smsAvailable: Boolean = false,
    val defaultMethod: String? = null,
    val backupCodesLeft: Int = 0,
    /** 패스키를 쓰지 않는 서버면 null. */
    val passkeys: List<PasskeyInfo>? = null,
)

@Serializable
data class PasskeyInfo(val id: String, val name: String, val createdAt: String = "")

@Serializable
data class TotpSetup(val secret: String, val uri: String)

/** 첫 수단을 켠 때와 새로 만들 때만 코드가 온다. */
@Serializable
data class BackupCodes(val backupCodes: List<String>? = null)

@Serializable
data class LoginRequestInfo(val id: String, val device: String? = null, val requestedAt: String = "")

@Serializable
data class LoginRequests(val requests: List<LoginRequestInfo> = emptyList())

@Serializable
data class PasskeyLoginOptions(val flowId: String, val options: JsonElement)

@Serializable
private data class CodeBody(val code: String)

@Serializable
private data class MethodBody(val method: String)

@Serializable
private data class ApproveBody(val approve: Boolean)

@Serializable
private data class PasskeyBody(val name: String, val response: JsonElement)

@Serializable
private data class PasskeyLoginBody(val flowId: String, val device: Device, val response: JsonElement)

/** 2단계의 두 번째 단계. `path` 는 `verify`·`approval/result`. */
suspend fun PickleApi.mfaSignIn(path: String, request: MfaRequest): ApiResult<PasswordResponse> =
    post("v1/auth/mfa/$path", WireJson.encodeToString(request)) { WireJson.decodeFromString<PasswordResponse>(it) }

/** 답에 값이 없는 `sms`·`approval`·`cancel`. */
suspend fun PickleApi.mfaAsk(path: String, request: MfaRequest): ApiResult<Unit> =
    post("v1/auth/mfa/$path", WireJson.encodeToString(request)) { }

suspend fun PickleApi.mfaStatus(token: String): ApiResult<MfaStatus> = get("v1/mfa", token) { WireJson.decodeFromString<MfaStatus>(it) }

suspend fun PickleApi.totpSetup(token: String): ApiResult<TotpSetup> = post("v1/mfa/totp", "{}", token) { WireJson.decodeFromString<TotpSetup>(it) }

suspend fun PickleApi.totpConfirm(token: String, code: String): ApiResult<BackupCodes> =
    post("v1/mfa/totp/confirm", WireJson.encodeToString(CodeBody(code)), token) { WireJson.decodeFromString<BackupCodes>(it) }

suspend fun PickleApi.smsFactorOn(token: String): ApiResult<BackupCodes> = post("v1/mfa/sms", "{}", token) { WireJson.decodeFromString<BackupCodes>(it) }

/** `factor` 는 `totp`·`sms`. */
suspend fun PickleApi.factorOff(token: String, factor: String): ApiResult<Unit> = delete("v1/mfa/$factor", token) { }

suspend fun PickleApi.defaultFactor(token: String, method: String): ApiResult<MfaStatus> =
    put("v1/mfa/default", WireJson.encodeToString(MethodBody(method)), token) { WireJson.decodeFromString<MfaStatus>(it) }

suspend fun PickleApi.newBackupCodes(token: String): ApiResult<BackupCodes> =
    post("v1/mfa/backup-codes", "{}", token) { WireJson.decodeFromString<BackupCodes>(it) }

suspend fun PickleApi.loginRequests(token: String): ApiResult<LoginRequests> = get("v1/mfa/requests", token) { WireJson.decodeFromString<LoginRequests>(it) }

suspend fun PickleApi.answerLoginRequest(token: String, id: String, approve: Boolean): ApiResult<Unit> =
    post("v1/mfa/requests/$id", WireJson.encodeToString(ApproveBody(approve)), token) { }

/** 휴대폰의 패스키 창에 그대로 넘기는 JSON. */
suspend fun PickleApi.passkeyRegisterOptions(token: String): ApiResult<String> = post("v1/passkeys/options", "{}", token) { it }

suspend fun PickleApi.registerPasskey(token: String, name: String, response: JsonElement): ApiResult<Unit> =
    post("v1/passkeys", WireJson.encodeToString(PasskeyBody(name, response)), token) { }

suspend fun PickleApi.deletePasskey(token: String, id: String): ApiResult<Unit> = delete("v1/passkeys/$id", token) { }

suspend fun PickleApi.passkeyLoginOptions(): ApiResult<PasskeyLoginOptions> =
    call(HttpMethod.Post, endpoint("v1/auth/passkey/options"), null, "{}") { WireJson.decodeFromString<PasskeyLoginOptions>(it) }

suspend fun PickleApi.passkeyLogin(flowId: String, device: Device, response: JsonElement): ApiResult<PasswordResponse> =
    post("v1/auth/passkey/login", WireJson.encodeToString(PasskeyLoginBody(flowId, device, response))) { WireJson.decodeFromString<PasswordResponse>(it) }

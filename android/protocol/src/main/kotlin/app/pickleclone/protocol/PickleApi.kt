package app.pickleclone.protocol

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException

sealed interface ApiResult<out T> {
    data class Ok<T>(val value: T) : ApiResult<T>

    /** 서버가 오류로 답했다. `error` 는 `{error:{code,…}}` 본문(없으면 null). */
    data class Failure(val status: Int, val error: ApiErrorBody?) : ApiResult<Nothing>

    /** 서버에 닿지 못했다. */
    data class NetworkError(val cause: Throwable) : ApiResult<Nothing>
}


/** 서버 REST 호출. 인증이 필요한 호출은 액세스 토큰을 받는다(갱신은 [SessionManager] 가 맡는다). */
class PickleApi(
    baseUrl: String,
    private val http: OkHttpClient = pickleHttpClient(),
) {
    val baseUrl: HttpUrl = baseUrl.toHttpUrl()
    private val jsonType = "application/json; charset=utf-8".toMediaType()

    /** Custom Tabs 로 열 로그인 시작 주소. */
    fun startUrl(provider: String, appChallenge: String, inviteToken: String?): String =
        baseUrl.newBuilder()
            .addPathSegments("auth/start")
            .addQueryParameter("provider", provider)
            .addQueryParameter("app_challenge", appChallenge)
            .apply { if (inviteToken != null) addQueryParameter("invite_token", inviteToken) }
            .build()
            .toString()

    suspend fun checkInvite(code: String, deviceId: String): ApiResult<InviteCheckResponse> =
        send(post("v1/invites/check", WireJson.encodeToString(InviteCheckRequest(code)), null, mapOf("X-Device-Id" to deviceId))) {
            WireJson.decodeFromString<InviteCheckResponse>(it)
        }

    suspend fun redeem(request: RedeemRequest): ApiResult<RedeemResponse> =
        send(post("v1/auth/ticket/redeem", WireJson.encodeToString(request))) { WireJson.decodeFromString<RedeemResponse>(it) }

    /** 셀프 서버의 접속 코드 로그인(명세 08 §16). 응답은 티켓 교환과 같다. */
    /** 이 서버가 켠 로그인 방식. 이 경로가 없는 옛 서버는 404. */
    suspend fun authMethods(): ApiResult<AuthMethodsResponse> =
        send(Request.Builder().url(url("v1/auth/methods")).get().build()) { WireJson.decodeFromString<AuthMethodsResponse>(it) }

    suspend fun selfLogin(code: String, device: Device): ApiResult<RedeemResponse> =
        send(post("v1/auth/self", WireJson.encodeToString(SelfLoginRequest(code, device)))) { WireJson.decodeFromString<RedeemResponse>(it) }

    /** 자체 로그인(명세 09 §5). `path` 는 `signup/start`·`signup/verify`·`signup/complete`·`login`·`login/verify`. */
    suspend fun password(path: String, request: PasswordRequest, accessToken: String? = null): ApiResult<PasswordResponse> =
        send(post("v1/auth/password/$path", WireJson.encodeToString(request), accessToken)) { WireJson.decodeFromString<PasswordResponse>(it) }

    suspend fun passwordStatus(accessToken: String): ApiResult<PasswordStatus> =
        send(authorizedGet("v1/auth/password/status", accessToken)) { WireJson.decodeFromString<PasswordStatus>(it) }

    suspend fun refresh(refreshToken: String): ApiResult<TokenPair> =
        send(post("v1/auth/refresh", WireJson.encodeToString(RefreshRequest(refreshToken)))) { WireJson.decodeFromString<TokenPair>(it) }

    /** 이 기기의 FCM 토큰을 등록·갱신한다(204). */
    suspend fun registerPushToken(accessToken: String, fcmToken: String): ApiResult<Unit> =
        send(post("v1/devices/push-token", WireJson.encodeToString(PushTokenRequest(fcmToken)), accessToken)) { }

    suspend fun logout(accessToken: String): ApiResult<Unit> = send(post("v1/auth/logout", "{}", accessToken)) { }

    suspend fun devices(accessToken: String): ApiResult<DevicesResponse> =
        send(authorizedGet("v1/devices", accessToken)) { WireJson.decodeFromString<DevicesResponse>(it) }

    suspend fun me(accessToken: String): ApiResult<MeResponse> =
        send(Request.Builder().url(url("v1/me")).header("Authorization", "Bearer $accessToken").get().build()) {
            WireJson.decodeFromString<MeResponse>(it)
        }

    /** null 인 칸은 그대로 둔다. */
    suspend fun saveNotificationSettings(accessToken: String, taskDone: Boolean? = null, peer: Boolean? = null): ApiResult<NotificationSettings> =
        send(
            Request.Builder().url(url("v1/settings/notifications")).header("Authorization", "Bearer $accessToken")
                .put(WireJson.encodeToString(NotificationSettings(taskDone, peer)).toRequestBody(jsonType)).build(),
        ) { WireJson.decodeFromString<NotificationSettings>(it) }

    suspend fun agreeTerms(accessToken: String, version: String): ApiResult<StepResponse> =
        send(post("v1/onboarding/terms", WireJson.encodeToString(TermsRequest(version)), accessToken)) { WireJson.decodeFromString<StepResponse>(it) }

    suspend fun saveProfile(accessToken: String, name: String, birthDate: String): ApiResult<StepResponse> =
        send(post("v1/onboarding/profile", WireJson.encodeToString(ProfileRequest(name, birthDate)), accessToken)) {
            WireJson.decodeFromString<StepResponse>(it)
        }

    suspend fun namePickle(accessToken: String, name: String): ApiResult<StepResponse> =
        send(post("v1/onboarding/pickle-name", WireJson.encodeToString(PickleNameRequest(name)), accessToken)) {
            WireJson.decodeFromString<StepResponse>(it)
        }

    suspend fun setAutonomy(accessToken: String, level: String): ApiResult<Unit> =
        send(
            Request.Builder()
                .url(url("v1/pickle/autonomy"))
                .header("Authorization", "Bearer $accessToken")
                .put(WireJson.encodeToString(AutonomyRequest(level)).toRequestBody(jsonType))
                .build(),
        ) { }

    /** 과거 말풍선(오래된 것부터). `before` 는 목록 맨 앞 말풍선의 seq. */
    suspend fun messages(accessToken: String, before: Long? = null, limit: Int = 50): ApiResult<MessagesResponse> =
        send(
            Request.Builder()
                .url(baseUrl.newBuilder().addPathSegments("v1/messages").addQueryParameter("limit", limit.toString()).apply { before?.let { addQueryParameter("before", it.toString()) } }.build())
                .header("Authorization", "Bearer $accessToken")
                .get()
                .build(),
        ) { WireJson.decodeFromString<MessagesResponse>(it) }

    /** 보관함 목록(최신 순). `cursor` 는 이전 쪽의 `next`. */
    suspend fun artifacts(accessToken: String, cursor: String? = null): ApiResult<ArtifactsPage> =
        send(
            Request.Builder()
                .url(baseUrl.newBuilder().addPathSegments("v1/artifacts").apply { cursor?.let { addQueryParameter("cursor", it) } }.build())
                .header("Authorization", "Bearer $accessToken")
                .get()
                .build(),
        ) { WireJson.decodeFromString<ArtifactsPage>(it) }

    suspend fun artifact(accessToken: String, id: String): ApiResult<Artifact> =
        send(authorizedGet("v1/artifacts/$id", accessToken)) { WireJson.decodeFromString<Artifact>(it) }

    /** 서버가 정화한 HTML 문서(md 보기 시트가 격리 WebView 에 연다). */
    suspend fun artifactRender(accessToken: String, id: String): ApiResult<String> =
        send(authorizedGet("v1/artifacts/$id/render", accessToken)) { it }

    /** 원본 md 바이트(저장·공유). */
    suspend fun artifactDownload(accessToken: String, id: String): ApiResult<ByteArray> =
        sendBytes(authorizedGet("v1/artifacts/$id/download", accessToken))

    /** 직접 조작(넷째 조각 명세 §8): worker 에게 연결·영상 켜기를 시킨다(202). */
    suspend fun prepareLiveView(accessToken: String, requestId: String): ApiResult<Unit> =
        send(post("v1/requests/$requestId/live-view/prepare", "{}", accessToken)) { }

    suspend fun liveView(accessToken: String, requestId: String): ApiResult<LiveViewResponse> =
        send(authorizedGet("v1/requests/$requestId/live-view", accessToken)) { WireJson.decodeFromString<LiveViewResponse>(it) }

    /** 「다 했어요」(`done`)·「그만두기」. 이미 닫힌 요청도 200 이다. */
    suspend fun answerTakeover(accessToken: String, requestId: String, done: Boolean): ApiResult<Unit> =
        send(post("v1/requests/$requestId/takeover/${if (done) "done" else "dismiss"}", "{}", accessToken)) { }

    /** 서버 주도 UI 번들 원본. `etag` 를 주면 조건부 요청이고 안 바뀌었으면 [BundleFetch.NotModified]. */
    suspend fun bundle(ref: String, etag: String? = null): ApiResult<BundleFetch> = withContext(Dispatchers.IO) {
        try {
            val req = Request.Builder().url(url("v1/bundles/$ref")).apply { etag?.let { header("If-None-Match", it) } }.get().build()
            http.newCall(req).execute().use { res ->
                when {
                    res.code == 304 -> ApiResult.Ok(BundleFetch.NotModified)
                    res.isSuccessful -> ApiResult.Ok(BundleFetch.Fresh(res.body.string(), res.header("ETag")))
                    else -> ApiResult.Failure(res.code, null)
                }
            }
        } catch (e: IOException) {
            ApiResult.NetworkError(e)
        }
    }

    internal fun authorizedGet(path: String, accessToken: String): Request =
        Request.Builder().url(url(path)).header("Authorization", "Bearer $accessToken").get().build()

    private suspend fun sendBytes(request: Request): ApiResult<ByteArray> = withContext(Dispatchers.IO) {
        try {
            http.newCall(request).execute().use { res ->
                if (res.isSuccessful) {
                    ApiResult.Ok(res.body.bytes())
                } else {
                    ApiResult.Failure(res.code, runCatching { WireJson.decodeFromString<ErrorEnvelope>(res.body.string()).error }.getOrNull())
                }
            }
        } catch (e: IOException) {
            ApiResult.NetworkError(e)
        }
    }

    private fun url(path: String) = baseUrl.newBuilder().addPathSegments(path).build()

    internal fun post(path: String, json: String, token: String? = null, headers: Map<String, String> = emptyMap()): Request =
        Request.Builder()
            .url(url(path))
            .apply {
                token?.let { header("Authorization", "Bearer $it") }
                headers.forEach { (k, v) -> header(k, v) }
            }
            .post(json.toRequestBody(jsonType))
            .build()

    internal suspend fun <T> send(request: Request, parse: (String) -> T): ApiResult<T> = withContext(Dispatchers.IO) {
        try {
            http.newCall(request).execute().use { res ->
                val body = res.body.string()
                if (res.isSuccessful) {
                    ApiResult.Ok(parse(body))
                } else {
                    val err = runCatching { WireJson.decodeFromString<ErrorEnvelope>(body).error }.getOrNull()
                    ApiResult.Failure(res.code, err)
                }
            }
        } catch (e: IOException) {
            ApiResult.NetworkError(e)
        } catch (e: SerializationException) {
            ApiResult.NetworkError(e)
        }
    }
}

sealed interface BundleFetch {
    data object NotModified : BundleFetch
    class Fresh(val text: String, val etag: String?) : BundleFetch
}

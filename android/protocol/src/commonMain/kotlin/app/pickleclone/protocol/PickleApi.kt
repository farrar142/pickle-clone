package app.pickleclone.protocol

import io.ktor.client.plugins.timeout
import io.ktor.client.HttpClient
import io.ktor.client.request.header
import io.ktor.client.request.url
import io.ktor.client.statement.bodyAsBytes
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.URLBuilder
import io.ktor.http.Url
import io.ktor.http.appendPathSegments
import io.ktor.http.isSuccess
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString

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
    internal val http: HttpClient = pickleHttpClient(),
    /** 로그인·연결 콜백을 받을 앱의 플랫폼. 없으면 서버는 안드로이드로 본다. */
    internal val platform: String? = null,
    /** 로그인 요청에 싣는 기기·설치 확인 값(명세 21 §16.27). 확인을 안 켠 서버는 읽지 않는다. */
    private val integrity: (() -> String)? = null,
) {
    val baseUrl: Url = Url(baseUrl)

    /** Custom Tabs 로 열 로그인 시작 주소. */
    fun startUrl(provider: String, appChallenge: String, inviteToken: String?): String =
        endpoint(
            "auth/start",
            query = buildMap {
                put("provider", provider)
                put("app_challenge", appChallenge)
                if (inviteToken != null) put("invite_token", inviteToken)
                if (platform != null) put("platform", platform)
            },
        ).toString()

    suspend fun checkInvite(code: String, deviceId: String): ApiResult<InviteCheckResponse> =
        post("v1/invites/check", WireJson.encodeToString(InviteCheckRequest(code)), null, mapOf("X-Device-Id" to deviceId)) {
            WireJson.decodeFromString<InviteCheckResponse>(it)
        }

    suspend fun redeem(request: RedeemRequest): ApiResult<PasswordResponse> =
        post("v1/auth/ticket/redeem", WireJson.encodeToString(request)) { WireJson.decodeFromString<PasswordResponse>(it) }

    /** 이 서버가 켠 로그인 방식. 이 경로가 없는 옛 서버는 404. */
    suspend fun authMethods(): ApiResult<AuthMethodsResponse> =
        call(HttpMethod.Get, endpoint("v1/auth/methods"), token = null) { WireJson.decodeFromString<AuthMethodsResponse>(it) }

    /** 자체 로그인(명세 09 §5). `path` 는 `signup/start`·`signup/verify`·`signup/complete`·`login`·`login/verify`. */
    suspend fun password(path: String, request: PasswordRequest, accessToken: String? = null): ApiResult<PasswordResponse> =
        post("v1/auth/password/$path", WireJson.encodeToString(request), accessToken) { WireJson.decodeFromString<PasswordResponse>(it) }

    suspend fun phoneLoginCode(request: PhoneLoginCodeRequest): ApiResult<PhoneCode> =
        post("v1/auth/phone/codes", WireJson.encodeToString(request)) { WireJson.decodeFromString<PhoneCode>(it) }

    suspend fun phoneLogin(request: PhoneLoginRequest): ApiResult<PasswordResponse> =
        post("v1/auth/phone/login", WireJson.encodeToString(request)) { WireJson.decodeFromString<PasswordResponse>(it) }

    suspend fun passwordStatus(accessToken: String): ApiResult<PasswordStatus> =
        get("v1/auth/password/status", accessToken) { WireJson.decodeFromString<PasswordStatus>(it) }

    suspend fun refresh(refreshToken: String): ApiResult<TokenPair> =
        post("v1/auth/refresh", WireJson.encodeToString(RefreshRequest(refreshToken))) { WireJson.decodeFromString<TokenPair>(it) }

    /** 이 기기의 FCM 토큰을 등록·갱신한다(204). */
    suspend fun saveAppVersion(accessToken: String, appVersion: String): ApiResult<Unit> =
        post("v1/devices/app-version", WireJson.encodeToString(AppVersionRequest(appVersion, platform)), accessToken) { }

    /** 아이폰 잠금 화면 현황 하나를 푸시로 고칠 토큰. [key] 는 작업이나 통화의 id. */
    suspend fun registerLiveActivity(accessToken: String, key: String, token: String): ApiResult<Unit> =
        put("v1/devices/live-activity", WireJson.encodeToString(LiveActivityRequest(key, token)), accessToken) { }

    suspend fun registerPushToken(accessToken: String, fcmToken: String, taskProgress: Boolean = false): ApiResult<Unit> =
        post("v1/devices/push-token", WireJson.encodeToString(PushTokenRequest(fcmToken, taskProgress, platform)), accessToken) { }

    suspend fun logout(accessToken: String): ApiResult<Unit> = post("v1/auth/logout", "{}", accessToken) { }

    suspend fun devices(accessToken: String): ApiResult<DevicesResponse> =
        get("v1/devices", accessToken) { WireJson.decodeFromString<DevicesResponse>(it) }

    suspend fun signOutDevice(accessToken: String, id: String): ApiResult<Unit> = delete("v1/devices/$id", accessToken) { }

    suspend fun signOutOtherDevices(accessToken: String): ApiResult<Unit> = post("v1/devices/sign-out-others", "{}", accessToken) { }

    suspend fun accountSecurity(accessToken: String): ApiResult<AccountSecurity> =
        get("v1/account/security", accessToken) { WireJson.decodeFromString<AccountSecurity>(it) }

    /** 로그인 없이 읽는다. [platform] 은 `android` 또는 `ios`. */
    suspend fun appVersion(platform: String): ApiResult<AppVersionPolicy> =
        call(HttpMethod.Get, endpoint("v1/app-version", query = mapOf("platform" to platform)), null) { WireJson.decodeFromString<AppVersionPolicy>(it) }

    suspend fun suspension(accessToken: String): ApiResult<AccountSuspension> =
        get("v1/account/suspension", accessToken) { WireJson.decodeFromString<AccountSuspension>(it) }

    suspend fun me(accessToken: String): ApiResult<MeResponse> =
        get("v1/me", accessToken) { WireJson.decodeFromString<MeResponse>(it) }

    /** null 인 칸은 그대로 둔다. */
    suspend fun saveNotificationSettings(accessToken: String, taskDone: Boolean? = null, peer: Boolean? = null, all: Boolean? = null, progress: Boolean? = null, friendRequest: Boolean? = null, friendAccept: Boolean? = null, chat: Boolean? = null, quiet: Boolean? = null, quietFrom: Int? = null, quietTo: Int? = null, marketing: Boolean? = null): ApiResult<NotificationSettings> =
        put("v1/settings/notifications", WireJson.encodeToString(NotificationSettings(marketing, taskDone, peer, all, progress, friendRequest, friendAccept, chat, quiet, quietFrom, quietTo)), accessToken) {
            WireJson.decodeFromString<NotificationSettings>(it)
        }

    /** 알림에서 보낸 답장. 앱이 떠 있지 않아도 채팅의 말이 된다. */
    suspend fun sendReply(accessToken: String, text: String, clientId: String): ApiResult<Unit> =
        post("v1/messages", WireJson.encodeToString(ReplyRequest(text, clientId)), accessToken) { }

    suspend fun sendReport(accessToken: String, report: ReportRequest): ApiResult<Unit> =
        post("v1/reports", WireJson.encodeToString(report), accessToken) { }

    suspend fun joinWaitlist(request: WaitlistRequest): ApiResult<WaitlistTicket> =
        post("v1/waitlist", WireJson.encodeToString(request)) { WireJson.decodeFromString<WaitlistTicket>(it) }

    suspend fun leaveWaitlist(token: String): ApiResult<Unit> =
        call(HttpMethod.Delete, endpoint("v1/waitlist"), null, WireJson.encodeToString(WaitlistTicket(token))) { }

    /** 초대한 사람을 연락처에 넣고 그 이름을 돌려준다. 공개 범위는 서버가 초대 관계로 정한다. */
    suspend fun addInviter(accessToken: String, contactId: String): ApiResult<String> =
        post("v1/contacts", WireJson.encodeToString(InviterRequest(contactId)), accessToken) { WireJson.decodeFromString<InviterContact>(it).alias }

    suspend fun agreeTerms(accessToken: String, version: String, marketing: Boolean = false): ApiResult<StepResponse> =
        post("v1/onboarding/terms", WireJson.encodeToString(TermsRequest(version, marketing)), accessToken) { WireJson.decodeFromString<StepResponse>(it) }

    suspend fun saveProfile(accessToken: String, name: String, birthDate: String, country: String? = null): ApiResult<StepResponse> =
        post("v1/onboarding/profile", WireJson.encodeToString(ProfileRequest(name, birthDate, country)), accessToken) {
            WireJson.decodeFromString<StepResponse>(it)
        }

    suspend fun namePickle(accessToken: String, name: String): ApiResult<StepResponse> =
        post("v1/onboarding/pickle-name", WireJson.encodeToString(PickleNameRequest(name)), accessToken) {
            WireJson.decodeFromString<StepResponse>(it)
        }

    suspend fun setAutonomy(accessToken: String, level: String): ApiResult<Unit> =
        put("v1/pickle/autonomy", WireJson.encodeToString(AutonomyRequest(level)), accessToken) { }

    /** 과거 말풍선(오래된 것부터). `before` 는 목록 맨 앞 말풍선의 seq. */
    suspend fun messages(accessToken: String, before: Long? = null, limit: Int = 50): ApiResult<MessagesResponse> {
        val query = buildMap {
            put("limit", limit.toString())
            before?.let { put("before", it.toString()) }
        }
        return call(HttpMethod.Get, endpoint("v1/messages", query = query), accessToken) { WireJson.decodeFromString<MessagesResponse>(it) }
    }

    /** 보관함 목록(최신 순). `cursor` 는 이전 쪽의 `next`. */
    suspend fun linkPreview(accessToken: String, messageId: String, url: String): ApiResult<LinkPreviewResponse> =
        post("v1/link-preview", WireJson.encodeToString(LinkPreviewRequest(messageId, url)), accessToken) { WireJson.decodeFromString<LinkPreviewResponse>(it) }

    suspend fun react(accessToken: String, messageId: String, emoji: String, on: Boolean): ApiResult<WireMessage> =
        put("v1/messages/$messageId/reactions", WireJson.encodeToString(ReactionRequest(emoji, on)), accessToken) { WireJson.decodeFromString<WireMessage>(it) }

    suspend fun artifacts(accessToken: String, cursor: String? = null): ApiResult<ArtifactsPage> {
        val query = buildMap { cursor?.let { put("cursor", it) } }
        return call(HttpMethod.Get, endpoint("v1/artifacts", query = query), accessToken) { WireJson.decodeFromString<ArtifactsPage>(it) }
    }

    suspend fun artifact(accessToken: String, id: String): ApiResult<Artifact> =
        get("v1/artifacts/$id", accessToken) { WireJson.decodeFromString<Artifact>(it) }

    /** 서버가 정화한 HTML 문서(md 보기 시트가 격리 WebView 에 연다). */
    suspend fun artifactRender(accessToken: String, id: String): ApiResult<String> =
        get("v1/artifacts/$id/render", accessToken) { it }

    /** 원본 md 바이트(저장·공유). */
    suspend fun artifactDownload(accessToken: String, id: String): ApiResult<ByteArray> =
        getBytes("v1/artifacts/$id/download", accessToken)

    /** 직접 조작(넷째 조각 명세 §8): worker 에게 연결·영상 켜기를 시킨다(202). */
    suspend fun prepareLiveView(accessToken: String, requestId: String): ApiResult<Unit> =
        post("v1/requests/$requestId/live-view/prepare", "{}", accessToken) { }

    suspend fun liveView(accessToken: String, requestId: String): ApiResult<LiveViewResponse> =
        get("v1/requests/$requestId/live-view", accessToken) { WireJson.decodeFromString<LiveViewResponse>(it) }

    /** 일하는 동안 화면 보기. 조작은 서버가 버린다. */
    suspend fun prepareTaskLiveView(accessToken: String, taskId: String): ApiResult<Unit> =
        post("v1/tasks/$taskId/live-view/prepare", "{}", accessToken) { }

    suspend fun taskLiveView(accessToken: String, taskId: String): ApiResult<LiveViewResponse> =
        get("v1/tasks/$taskId/live-view", accessToken) { WireJson.decodeFromString<LiveViewResponse>(it) }

    /** 일하는 동안 직접 조작하겠다고 알린다. 피클이 안전한 곳에서 멈추면 요청이 열린다. */
    suspend fun askTaskTakeover(accessToken: String, taskId: String): ApiResult<TaskTakeoverResponse> =
        post("v1/tasks/$taskId/takeover", "{}", accessToken) { WireJson.decodeFromString<TaskTakeoverResponse>(it) }

    suspend fun taskTakeover(accessToken: String, taskId: String): ApiResult<TaskTakeoverResponse> =
        get("v1/tasks/$taskId/takeover", accessToken) { WireJson.decodeFromString<TaskTakeoverResponse>(it) }

    /** 「다 했어요」(`done`)·「그만두기」. 이미 닫힌 요청도 200 이다. */
    suspend fun answerTakeover(accessToken: String, requestId: String, done: Boolean): ApiResult<Unit> =
        post("v1/requests/$requestId/takeover/${if (done) "done" else "dismiss"}", "{}", accessToken) { }

    /** 서버 주도 UI 번들 원본. `etag` 를 주면 조건부 요청이고 안 바뀌었으면 [BundleFetch.NotModified]. */
    suspend fun bundle(ref: String, etag: String? = null): ApiResult<BundleFetch> = http.apiRequest({
        url(endpoint("v1/bundles/$ref"))
        etag?.let { header(HttpHeaders.IfNoneMatch, it) }
    }) { res ->
        when {
            res.status == HttpStatusCode.NotModified -> ApiResult.Ok(BundleFetch.NotModified)
            res.status.isSuccess() -> ApiResult.Ok(BundleFetch.Fresh(res.bodyAsText(), res.headers[HttpHeaders.ETag]))
            else -> ApiResult.Failure(res.status.value, null)
        }
    }

    internal suspend fun getBytes(path: String, accessToken: String, query: Map<String, String> = emptyMap()): ApiResult<ByteArray> = http.apiRequest({
        url(endpoint(path, query = query))
        bearer(accessToken)
    }) { res ->
        if (res.status.isSuccess()) {
            ApiResult.Ok(res.bodyAsBytes())
        } else {
            ApiResult.Failure(res.status.value, runCatching { WireJson.decodeFromString<ErrorEnvelope>(res.bodyAsText()).error }.getOrNull())
        }
    }

    /** [segment] 는 서버가 준 id 다. 한 조각으로 넣어 경로를 벗어나지 못하게 한다. */
    internal fun endpoint(path: String, segment: String? = null, query: Map<String, String> = emptyMap()): Url =
        URLBuilder(baseUrl).apply {
            appendPathSegments(path.split('/'))
            segment?.let { appendPathSegments(listOf(it), encodeSlash = true) }
            query.forEach { (k, v) -> parameters.append(k, v) }
        }.build()

    internal suspend fun <T> call(
        method: HttpMethod,
        url: Url,
        token: String?,
        json: String? = null,
        headers: Map<String, String> = emptyMap(),
        socketTimeout: Long? = null,
        parse: (String) -> T,
    ): ApiResult<T> = http.apiRequest({
        this.method = method
        url(url)
        token?.let { bearer(it) }
        headers.forEach { (k, v) -> header(k, v) }
        if (integrity != null && ("/v1/auth/" in url.encodedPath || url.encodedPath.endsWith("/v1/waitlist"))) header("x-pickle-integrity", integrity.invoke())
        json?.let { jsonBody(it) }
        socketTimeout?.let { timeout { socketTimeoutMillis = it } }
    }) { it.toResult(parse) }

    internal suspend fun <T> get(path: String, token: String, parse: (String) -> T) = call(HttpMethod.Get, endpoint(path), token, parse = parse)

    /** 바깥 서버를 기다렸다 답하는 요청. */
    internal suspend fun <T> postWaiting(path: String, json: String, token: String, parse: (String) -> T) =
        call(HttpMethod.Post, endpoint(path), token, json, socketTimeout = OUTSIDE_TIMEOUT_MILLIS, parse = parse)

    internal suspend fun <T> post(path: String, json: String, token: String? = null, headers: Map<String, String> = emptyMap(), parse: (String) -> T) =
        call(HttpMethod.Post, endpoint(path), token, json, headers, parse = parse)

    internal suspend fun <T> put(path: String, json: String, token: String, parse: (String) -> T) = call(HttpMethod.Put, endpoint(path), token, json, parse = parse)

    internal suspend fun <T> patch(path: String, json: String, token: String, parse: (String) -> T) = call(HttpMethod.Patch, endpoint(path), token, json, parse = parse)

    internal suspend fun <T> delete(path: String, token: String, parse: (String) -> T) = call(HttpMethod.Delete, endpoint(path), token, parse = parse)
}

/** 서버가 바깥 서버에 여러 번 묻는다(한 번에 30초). */
private const val OUTSIDE_TIMEOUT_MILLIS = 100_000L

sealed interface BundleFetch {
    data object NotModified : BundleFetch
    class Fresh(val text: String, val etag: String?) : BundleFetch
}

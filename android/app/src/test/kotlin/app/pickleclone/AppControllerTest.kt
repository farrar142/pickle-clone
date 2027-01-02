package app.pickleclone

import app.pickleclone.protocol.AppVerifier
import app.pickleclone.protocol.OtherBuild
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.Incoming
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class AppControllerTest {
    private lateinit var fake: FakeServer
    private lateinit var h: Harness
    private val c get() = h.controller

    @Before
    fun setUp() {
        fake = FakeServer()
        h = Harness(fake)
    }

    @After
    fun tearDown() = fake.shutdown()

    private suspend fun openedUrl(): String = withTimeout(2000) { (c.effects.first() as Effect.OpenUrl).url }

    @Test
    fun 틀린_코드는_오류_문구_상태로() = runBlocking {
        fake.on("POST", "/v1/invites/check", """{"error":{"code":"invite_invalid","message":"x"}}""", 400)
        c.submitInvite("WRONG")
        assertEquals(Screen.Invite(error = UiError.InviteInvalid), c.screen.value)
    }

    @Test
    fun 쓴_코드와_시도_초과도_각자_오류() = runBlocking {
        fake.on("POST", "/v1/invites/check", """{"error":{"code":"invite_used"}}""", 409)
        c.submitInvite("USED")
        assertEquals(Screen.Invite(error = UiError.InviteUsed), c.screen.value)
        fake.on("POST", "/v1/invites/check", """{"error":{"code":"rate_limited"}}""", 429)
        c.submitInvite("X")
        assertEquals(Screen.Invite(error = UiError.RateLimited), c.screen.value)
    }

    @Test
    fun 맞는_코드는_inviteToken_을_들고_로그인으로_기기_id_를_보낸다() = runBlocking {
        fake.on("POST", "/v1/invites/check", """{"inviteToken":"tok-1"}""")
        c.submitInvite("  GOOD-CODE ")
        assertEquals(Screen.Login(inviteToken = "tok-1"), c.screen.value)
        val req = fake.requests.single()
        assertEquals("""{"code":"GOOD-CODE"}""", req.body.readUtf8())
        assertEquals(h.store.deviceId(), req.getHeader("X-Device-Id"))
    }

    @Test
    fun 로그인_방법은_옛_서버면_원래_화면이고_못_읽으면_알린_뒤_한_번_읽은_답은_남긴다() = runBlocking {
        c.loadLoginWays()
        assertEquals(LoginWays.Default, c.loginWays.value)
        fake.drop("GET", "/v1/auth/methods")
        c.loadLoginWays()
        assertEquals(LoginWays.Unreadable, c.loginWays.value)
        fake.on("GET", "/v1/auth/methods", """{"methods":[{"type":"password"}]}""")
        c.loadLoginWays()
        val known = LoginWays.Known(emptyList(), password = true)
        assertEquals(known, c.loginWays.value)
        fake.on("GET", "/v1/auth/methods", "{}", 500)
        c.loadLoginWays()
        assertEquals(known, c.loginWays.value)
    }

    @Test
    fun 이미_가입했어요는_서버를_부르지_않고_코드_없이_로그인으로() = runBlocking {
        c.haveAccount()
        assertEquals(Screen.Login(inviteToken = null), c.screen.value)
        assertEquals(0, fake.requests.size)
        c.chooseProvider("kakao")
        val url = openedUrl()
        assertTrue(url.contains("/auth/start?provider=kakao&app_challenge="))
        assertTrue(!url.contains("invite_token"))
    }

    @Test
    fun 공급자를_고르면_챌린지는_저장한_verifier_의_해시() = runBlocking {
        fake.on("POST", "/v1/invites/check", """{"inviteToken":"tok-1"}""")
        c.submitInvite("GOOD")
        c.chooseProvider("google")
        val url = openedUrl()
        assertEquals("fixed-verifier", h.store.pendingVerifier())
        assertTrue(url.contains("provider=google"))
        assertTrue(url.contains("app_challenge=${AppVerifier.challenge("fixed-verifier")}"))
        assertTrue(url.contains("invite_token=tok-1"))
    }

    @Test
    fun 로그인해_있지_않으면_밖에서_온_것을_버린다() = runBlocking {
        c.onLink("pickle://draft?text=hi")
        assertEquals(Incoming.Draft::class, c.incoming.value!!::class)
        c.consumed(c.incoming.value!!)
        c.onLink("${fake.baseUrl}/app/ticket")
        c.onLink("pickle://call")
        assertNull(c.incoming.value)
    }

    @Test
    fun 티켓으로_돌아오면_교환해_세션을_저장한다() = runBlocking {
        fake.on("POST", "/v1/auth/ticket/redeem", """{"accessToken":"a1","refreshToken":"r1","expiresIn":900,"user":{"id":"u1","name":null,"onboardingStep":"terms"}}""")
        fake.on("GET", "/v1/me", """{"user":{"id":"u1"},"pickle":null,"onboardingStep":"terms"}""")
        c.haveAccount()
        c.chooseProvider("google")
        c.onLink("${fake.baseUrl}/app/ticket?t=T-1")
        assertEquals(Screen.Terms(), c.screen.value)
        assertEquals(StoredSession("a1", "r1", "u1"), h.store.load())
        assertNull(h.store.pendingVerifier())
        val body = fake.requests.first { it.path == "/v1/auth/ticket/redeem" }.body.readUtf8()
        assertTrue(body.contains(""""ticket":"T-1""""))
        assertTrue(body.contains(""""appVerifier":"fixed-verifier""""))
        assertTrue(body.contains(""""device":{"id":"${h.store.deviceId()}","model":"Pixel","appVersion":"0.1.1"}"""))
    }

    @Test
    fun 티켓_없이_돌아오면_로그인_화면과_오류() = runBlocking {
        c.haveAccount()
        c.chooseProvider("google")
        c.onLink("${fake.baseUrl}/app/ticket")
        assertEquals(Screen.Login(null, UiError.LoginFailed), c.screen.value)
        assertEquals(0, fake.requests.size)
        assertNull(h.store.pendingVerifier())
    }

    @Test
    fun 오류_코드별_화면() = runBlocking {
        for ((code, expected) in listOf(
            "access_denied" to Screen.Login(null, UiError.AccessDenied),
            "state_expired" to Screen.Login(null, UiError.LoginExpired),
            "server_error" to Screen.Login(null, UiError.LoginFailed),
            "invite_required" to Screen.Invite(error = UiError.InviteRequired),
        )) {
            c.haveAccount()
            c.onLink("${fake.baseUrl}/app/ticket?error=$code")
            assertEquals(code, expected, c.screen.value)
        }
    }

    @Test
    fun 프로필_링크는_남의_프로필을_열고_다른_서버_링크는_버린다() = runBlocking {
        c.onLink("https://other.example/u/abcdefghij12")
        c.onLink("${fake.baseUrl}/u/short")
        assertNull(c.openProfile.value)
        c.onLink("${fake.baseUrl}/u/abcdefghij12")
        assertEquals("abcdefghij12", c.openProfile.value)
        c.closeProfile()
        assertNull(c.openProfile.value)
    }

    @Test
    fun 로그인_복귀가_아닌_주소는_무시() = runBlocking {
        c.haveAccount()
        c.onLink("${fake.baseUrl}/something")
        c.onLink(null)
        assertEquals(Screen.Login(null), c.screen.value)
    }

    @Test
    fun 세션이_만료되면_로그아웃처럼_추가_확인할_사람도_비운다() = runBlocking {
        h.store.save(StoredSession("a", "r", "u1"))
        fake.on("POST", "/v1/invites/check", """{"inviteToken":"tok-1","inviterContactId":"ZZ23456789"}""")
        c.submitInvite("ABCDEFGHJKLM")
        assertEquals("ZZ23456789", c.pendingContact.value)
        fake.on("POST", "/v1/auth/refresh", """{"error":{"code":"invalid_refresh"}}""", 401)
        h.chat.start()
        h.transport.next().listener.onClosed(4401, "expired")
        withTimeout(5_000) { c.pendingContact.first { it == null } }
        assertNull(h.store.pendingContact())
    }

    @Test
    fun 초대_링크는_코드를_채우고_가입_뒤_추가_확인할_사람을_갖고_있는다() = runBlocking {
        c.onLink("${fake.baseUrl}/join/ABCDEFGHJKLM")
        assertEquals(Screen.Invite(code = "ABCDEFGHJKLM"), c.screen.value)
        assertEquals("ABCDEFGHJKLM", h.store.pendingInvite())
        fake.on("POST", "/v1/invites/check", """{"inviteToken":"tok-1","inviterContactId":"ZZ23456789"}""")
        c.submitInvite("ABCDEFGHJKLM")
        assertEquals(Screen.Login(inviteToken = "tok-1"), c.screen.value)
        assertEquals("ZZ23456789", c.pendingContact.value)
    }

    @Test
    fun 다른_빌드의_링크는_동작하지_않고_알리기만_한다() = runBlocking {
        val other = OtherBuild("https://other.example.com", staging = true)
        val controller = AppController(
            api = h.api, sessions = h.sessions, store = h.store, install = InstallInfo(h.store.deviceId(), "Pixel", "0.1.1", "1"),
            serverBaseUrl = fake.baseUrl, scope = CoroutineScope(SupervisorJob() + Dispatchers.Default), chat = h.chat, otherBuild = other,
        )
        controller.onLink("https://other.example.com/add/AB12")
        assertEquals(other, controller.otherBuildLink.value)
        assertNull(controller.pendingContact.value)
        assertEquals(0, fake.requests.size)
        controller.closeOtherBuildLink()
        assertNull(controller.otherBuildLink.value)
    }

    @Test
    fun 추가_링크는_띄울_때까지_남는다() = runBlocking {
        c.onLink("${fake.baseUrl}/add/AB12")
        assertEquals("AB12", c.pendingContact.value)
        assertEquals("AB12", h.store.pendingContact())
        c.contactLinkShown()
        assertNull(c.pendingContact.value)
        assertNull(h.store.pendingContact())
        assertEquals(0, fake.requests.size)
    }

    @Test
    fun 프로세스가_죽어_verifier_를_잃었으면_다시_로그인() = runBlocking {
        c.haveAccount()
        c.onLink("${fake.baseUrl}/app/ticket?t=T-1")
        assertEquals(Screen.Login(null, UiError.LoginExpired), c.screen.value)
        assertEquals(0, fake.requests.size)
    }

    @Test
    fun 교환이_거부되면_다시_로그인_세션은_안_생김() = runBlocking {
        fake.on("POST", "/v1/auth/ticket/redeem", """{"error":{"code":"ticket_invalid"}}""", 400)
        c.haveAccount()
        c.chooseProvider("google")
        c.onLink("${fake.baseUrl}/app/ticket?t=T-1")
        assertEquals(Screen.Login(null, UiError.LoginExpired), c.screen.value)
        assertNull(h.store.load())
    }

    @Test
    fun 시작할_때_저장된_세션이_있으면_서버_단계에서_이어_간다() = runBlocking {
        h.store.save(StoredSession("a1", "r1", "u1"))
        fake.on("GET", "/v1/me", """{"user":{"id":"u1"},"pickle":null,"onboardingStep":"profile"}""")
        c.start()
        assertEquals(Screen.Profile(), c.screen.value)
    }

    @Test
    fun 시작할_때_세션이_없으면_초대_코드_화면() = runBlocking {
        c.start()
        assertEquals(Screen.Invite(), c.screen.value)
        assertEquals(0, fake.requests.size)
    }

    @Test
    fun 시작할_때_갱신_토큰까지_거부되면_세션을_지우고_초대_코드_화면() = runBlocking {
        h.store.save(StoredSession("a1", "r1", "u1"))
        fake.on("GET", "/v1/me", """{"error":{"code":"token_expired"}}""", 401)
        fake.on("POST", "/v1/auth/refresh", """{"error":{"code":"invalid_refresh"}}""", 401)
        c.start()
        assertEquals(Screen.Invite(), c.screen.value)
        assertNull(h.store.load())
    }

    @Test
    fun 이미_가입한_사람이_다시_로그인하면_피클_이름으로_채팅() = runBlocking {
        fake.on("POST", "/v1/auth/ticket/redeem", """{"accessToken":"a1","refreshToken":"r1","expiresIn":900,"user":{"id":"u1","name":"나","onboardingStep":"done"}}""")
        fake.on("GET", "/v1/me", """{"user":{"id":"u1"},"pickle":{"name":"Pico","readyAt":"2026-12-21T00:00:00Z"},"onboardingStep":"done"}""")
        c.haveAccount()
        c.chooseProvider("google")
        c.onLink("${fake.baseUrl}/app/ticket?t=T-1")
        assertEquals(Screen.Chat("Pico"), c.screen.value)
    }

    @Test
    fun 시작할_때_서버에_닿지_못하면_세션을_두고_연결이_붙으면_이어_간다() = runBlocking {
        h.store.save(StoredSession("a1", "r1", "u1"))
        fake.drop("GET", "/v1/me")
        c.start()
        assertEquals(Screen.Offline, c.screen.value)
        assertEquals(StoredSession("a1", "r1", "u1"), h.store.load())
        fake.on("GET", "/v1/me", """{"user":{"id":"u1"},"pickle":{"name":"Pico","readyAt":"2026-12-21T00:00:00Z"},"onboardingStep":"done"}""")
        h.transport.next().hello()
        withTimeout(3000) { while (c.screen.value !is Screen.Chat) kotlinx.coroutines.delay(10) }
        assertEquals(Screen.Chat("Pico"), c.screen.value)
    }

    @Test
    fun 덮어_깐_앱이_서버에_처음_붙으면_앱_버전을_알린다() = runBlocking {
        h.store.save(StoredSession("a1", "r1", "u1"))
        h.store.setReadyPickleName("Pico")
        fake.drop("GET", "/v1/me")
        fake.on("POST", "/v1/devices/app-version", "", 204)
        c.start()
        h.transport.next().hello()
        withTimeout(3000) { while (fake.count("/v1/devices/app-version") == 0) kotlinx.coroutines.delay(10) }
        val req = fake.requests.single { it.path == "/v1/devices/app-version" }
        assertEquals("Bearer a1", req.getHeader("Authorization"))
        assertEquals("""{"appVersion":"0.1.1"}""", req.body.readUtf8())
    }

    @Test
    fun 채팅까지_들어온_적이_있으면_오프라인으로_앱을_열어도_연결_대기_화면에_갇히지_않는다() = runBlocking {
        h.store.save(StoredSession("a1", "r1", "u1"))
        h.store.setReadyPickleName("Pico")
        fake.drop("GET", "/v1/me")
        c.start()
        assertEquals(Screen.Chat("Pico"), c.screen.value)
        assertEquals(StoredSession("a1", "r1", "u1"), h.store.load())
    }

    @Test
    fun 채팅에_들어오면_그_계정을_기억하고_로그아웃하면_잊는다() = runBlocking {
        h.store.save(StoredSession("a1", "r1", "u1"))
        fake.on("GET", "/v1/me", """{"user":{"id":"u1"},"pickle":{"name":"Pico","readyAt":"2026-12-21T00:00:00Z"},"onboardingStep":"done"}""")
        c.start()
        assertEquals("Pico", h.store.readyPickleName())
        c.signOut()
        assertNull(h.store.readyPickleName())
    }

    @Test
    fun 연결_대기_화면의_다시_시도는_서버_단계로() = runBlocking {
        h.store.save(StoredSession("a1", "r1", "u1"))
        fake.drop("GET", "/v1/me")
        c.start()
        fake.on("GET", "/v1/me", """{"user":{"id":"u1"},"pickle":null,"onboardingStep":"profile"}""")
        c.retryConnect()
        assertEquals(Screen.Profile(), c.screen.value)
    }

    @Test
    fun 로그인했던_기기는_로그아웃_뒤에도_로그인_화면으로_연다() = runBlocking {
        h.store.save(StoredSession("a1", "r1", "u1"))
        h.store.clear()
        c.start()
        assertEquals(Screen.Login(inviteToken = null), c.screen.value)
    }
}

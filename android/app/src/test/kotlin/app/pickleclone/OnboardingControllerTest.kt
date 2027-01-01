package app.pickleclone

import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import app.pickleclone.protocol.AccountPatch
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.AccountSave
import app.pickleclone.ui.AccountValues

class OnboardingControllerTest {
    private lateinit var fake: FakeServer
    private lateinit var h: Harness
    private val c get() = h.controller

    @Before
    fun setUp() {
        fake = FakeServer()
        h = Harness(fake)
        h.store.save(StoredSession("a1", "r1", "u1"))
    }

    @After
    fun tearDown() = fake.shutdown()

    private fun me(step: String, pickle: String = "null") =
        fake.on("GET", "/v1/me", """{"user":{"id":"u1"},"pickle":$pickle,"onboardingStep":"$step"}""")

    /** 피클 이름 뒤의 단계를 건너뛴다. */
    private suspend fun skipWelcome() {
        while (true) c.welcomeDone((c.screen.value as? Screen.Welcome)?.step ?: return)
    }

    @Test
    fun 단계마다_그_화면에서_이어_간다() = runBlocking {
        for ((step, screen) in listOf(
            "terms" to Screen.Terms(),
            "profile" to Screen.Profile(),
            "pickle_name" to Screen.PickleName(),
            "done" to Screen.Chat(null),
        )) {
            me(step)
            c.start()
            assertEquals(step, screen, c.screen.value)
        }
    }

    @Test
    fun 나이가_모자라면_세는_수를_들고_프로필에_남는다() = runBlocking {
        me("profile")
        c.start()
        fake.on("POST", "/v1/onboarding/profile", """{"error":{"code":"underage","message":"m","minAge":16}}""", 400)
        c.saveProfile("민수", "2015-01-01", "KR")
        assertEquals(Screen.Profile(error = UiError.Underage, minAge = 16), c.screen.value)
        assertTrue(fake.requests.last().body.readUtf8().contains("\"country\":\"KR\""))
    }

    @Test
    fun 옛_서버에는_바꿀_계정_값이_없고_피클_이름을_바꾸면_채팅의_이름도_바뀐다() = runBlocking {
        me("done", """{"name":"콩이"}""")
        c.start()
        assertNull(c.account())
        fake.on("GET", "/v1/me", """{"user":{"id":"u1","name":"민수","birthLocked":false,"country":"KR"},"pickle":{"name":"콩이","speechStyle":"casual"},"onboardingStep":"done"}""")
        assertEquals(AccountValues("민수", null, "KR", false, "콩이", "casual"), c.account())
        fake.on("PATCH", "/v1/me", """{"name":"민수","pickleName":"밤이","birthLocked":false}""")
        assertEquals(AccountSave.Saved, c.saveAccount(AccountPatch(pickleName = "밤이")))
        assertEquals(Screen.Chat("밤이"), c.screen.value)
        assertEquals("""{"pickleName":"밤이"}""", fake.requests.last().body.readUtf8())
        fake.on("PATCH", "/v1/me", """{"error":{"code":"id_taken","message":"m"}}""", 409)
        assertEquals(AccountSave.Failed("id_taken", null), c.saveAccount(AccountPatch(pickleId = "hana")))
    }

    @Test
    fun 약관_동의는_서버가_준_다음_단계로() = runBlocking {
        me("terms")
        c.start()
        fake.on("POST", "/v1/onboarding/terms", """{"onboardingStep":"profile"}""")
        c.agreeTerms("v1")
        assertEquals(Screen.Profile(), c.screen.value)
        assertTrue(fake.requests.last().body.readUtf8().contains("\"termsVersion\":\"v1\""))
    }

    @Test
    fun 이름과_생년월일은_걸러서_서버로() = runBlocking {
        me("profile")
        c.start()
        val before = fake.requests.size
        c.saveProfile("  ", "1990-01-01")
        assertEquals(Screen.Profile(error = UiError.InvalidProfile), c.screen.value)
        c.saveProfile("민수", "1990-13-40")
        assertEquals(Screen.Profile(error = UiError.InvalidProfile), c.screen.value)
        c.saveProfile("민수", "2999-01-01")
        assertEquals(Screen.Profile(error = UiError.InvalidProfile), c.screen.value)
        assertEquals(before, fake.requests.size)

        fake.on("POST", "/v1/onboarding/profile", """{"onboardingStep":"pickle_name"}""")
        c.saveProfile(" 민수 ", "1990-01-31")
        assertEquals(Screen.PickleName(), c.screen.value)
        assertTrue(fake.requests.last().body.readUtf8().contains("\"name\":\"민수\""))
    }

    @Test
    fun 피클_이름을_보내면_세팅_화면에_그_이름() = runBlocking {
        me("pickle_name")
        c.start()
        fake.on("POST", "/v1/onboarding/pickle-name", """{"onboardingStep":"setting"}""")
        c.namePickle("삐뺘")
        me("setting")
        skipWelcome()
        assertEquals(Screen.Setting("삐뺘"), c.screen.value)
    }

    @Test
    fun 단계가_어긋나_409면_서버의_단계_화면으로() = runBlocking {
        me("terms")
        c.start()
        fake.on("POST", "/v1/onboarding/terms", """{"error":{"code":"onboarding_step_mismatch","currentStep":"pickle_name"}}""", 409)
        c.agreeTerms("v1")
        assertEquals(Screen.PickleName(), c.screen.value)
    }

    @Test
    fun 네트워크가_끊기면_그_화면에_오류() = runBlocking {
        me("pickle_name")
        c.start()
        fake.shutdown()
        c.namePickle("삐뺘")
        me("setting")
        skipWelcome()
        assertEquals(Screen.PickleName(error = UiError.Network), c.screen.value)
        fake = FakeServer()
    }

    @Test
    fun 세팅_중_앱을_다시_열면_me_의_피클_이름으로_세팅_화면() = runBlocking {
        me("setting", """{"name":"삐뺘","readyAt":null}""")
        c.start()
        assertEquals(Screen.Setting("삐뺘"), c.screen.value)
    }

    @Test
    fun 세팅_중_연결이_붙으면_조회해서_끝났으면_채팅으로() = runBlocking {
        me("setting", """{"name":"삐뺘","readyAt":null}""")
        c.start()
        me("autonomy", """{"name":"삐뺘","readyAt":"2026-12-21T00:00:00Z"}""")
        h.transport.next().hello()
        withTimeout(3000) { while (c.screen.value !is Screen.Chat) delay(10) }
        assertEquals(Screen.Chat("삐뺘"), c.screen.value)
    }

    @Test
    fun 단계는_setting_인데_readyAt_이_있으면_바로_채팅() = runBlocking {
        me("setting", """{"name":"삐뺘","readyAt":"2026-12-21T00:00:00Z"}""")
        c.start()
        assertEquals(Screen.Chat("삐뺘"), c.screen.value)
    }

    @Test
    fun ready_이벤트가_오면_조회해서_채팅으로() = runBlocking {
        me("setting", """{"name":"삐뺘","readyAt":null}""")
        c.start()
        val conn = h.transport.next()
        conn.hello()
        // 아직 세팅 중이면 그대로 둔다
        me("autonomy", """{"name":"삐뺘","readyAt":"2026-12-21T00:00:00Z"}""")
        conn.pickleReady(1)
        withTimeout(3000) { while (c.screen.value !is Screen.Chat) delay(10) }
        assertEquals(Screen.Chat("삐뺘"), c.screen.value)
    }

    @Test
    fun 생년월일은_숫자_8자리로도_받아_하이픈_꼴로_보낸다() = runBlocking {
        me("profile")
        c.start()
        fake.on("POST", "/v1/onboarding/profile", """{"onboardingStep":"pickle_name"}""")
        c.saveProfile("민수", "19900131")
        assertEquals(Screen.PickleName(), c.screen.value)
        assertTrue(fake.requests.last().body.readUtf8().contains("\"birthDate\":\"1990-01-31\""))
    }

    @Test
    fun 프로세스가_죽었다_복원돼도_Loading_이면_시작한다() = runBlocking {
        me("profile")
        assertEquals(Screen.Loading, c.screen.value)
        c.open(link = null, restored = true)
        assertEquals(Screen.Profile(), c.screen.value)
    }

    @Test
    fun 복원된_화면은_예전_링크를_다시_처리하지_않는다() = runBlocking {
        me("profile")
        c.open(link = "${fake.baseUrl}/app/ticket?t=OLD", restored = true)
        assertEquals(0, fake.count("/v1/auth/ticket/redeem"))
        assertEquals(Screen.Profile(), c.screen.value)
    }

    @Test
    fun 로그인된_채_이미_쓴_티켓_링크가_와도_화면을_유지한다() = runBlocking {
        me("profile")
        c.start()
        c.onLink("${fake.baseUrl}/app/ticket?t=USED")
        assertEquals(Screen.Profile(), c.screen.value)
        assertEquals(0, fake.count("/v1/auth/ticket/redeem"))
    }

    @Test
    fun 로그아웃하면_서버_세션을_폐기하고_저장소를_비우고_초대_코드_화면() = runBlocking {
        me("done")
        c.start()
        fake.on("POST", "/v1/auth/logout", "", 204)
        c.signOut()
        assertEquals(Screen.Invite(), c.screen.value)
        assertNull(h.store.load())
        assertEquals(1, fake.count("/v1/auth/logout"))
    }

    @Test
    fun 서버가_로그아웃을_못_받아도_기기에서는_로그아웃된다() = runBlocking {
        me("done")
        c.start()
        fake.shutdown()
        c.signOut()
        assertEquals(Screen.Invite(), c.screen.value)
        assertNull(h.store.load())
        fake = FakeServer()
    }

    @Test
    fun 세팅이_곧바로_끝나도_세팅_화면을_남은_만큼_보인다() = runBlocking {
        me("pickle_name")
        c.start()
        fake.on("POST", "/v1/onboarding/pickle-name", """{"onboardingStep":"setting"}""")
        c.namePickle("삐뺘")
        me("setting")
        skipWelcome()
        assertEquals(Screen.Setting("삐뺘"), c.screen.value)
        h.clock += 400
        me("autonomy", """{"name":"삐뺘","readyAt":"2026-12-21T00:00:00Z"}""")
        h.transport.next().hello()
        withTimeout(3000) { while (c.screen.value !is Screen.Chat) delay(10) }
        assertEquals(listOf(SETTING_MIN_MS - 400), h.paused.toList())
    }

    @Test
    fun 세팅이_오래_걸렸으면_더_기다리지_않는다() = runBlocking {
        me("pickle_name")
        c.start()
        fake.on("POST", "/v1/onboarding/pickle-name", """{"onboardingStep":"setting"}""")
        c.namePickle("삐뺘")
        me("setting")
        skipWelcome()
        h.clock += 5_000
        me("autonomy", """{"name":"삐뺘","readyAt":"2026-12-21T00:00:00Z"}""")
        h.transport.next().hello()
        withTimeout(3000) { while (c.screen.value !is Screen.Chat) delay(10) }
        assertEquals(emptyList<Long>(), h.paused.toList())
    }

    @Test
    fun 가입_흐름은_이름_뒤에_한_번_초대한_사람을_넣고_알린_다음_채팅으로() = runBlocking {
        fake.on("POST", "/v1/invites/check", """{"inviteToken":"t","inviterContactId":"PKL-AAAA"}""")
        c.submitInvite("CODE")
        h.store.save(StoredSession("a1", "r1", "u1"))
        me("pickle_name")
        c.start()
        fake.on("POST", "/v1/onboarding/pickle-name", """{"onboardingStep":"setting"}""")
        fake.on("POST", "/v1/contacts", """{"id":"c1","alias":"지우","level":"stranger"}""", 201)
        c.namePickle("삐뺘")
        assertEquals(Screen.Welcome(WelcomeStep.Intro, "삐뺘", "지우"), c.screen.value)
        // 넣었으면 채팅에서 다시 묻지 않는다.
        assertNull(c.pendingContact.value)
        c.welcomeDone(WelcomeStep.Intro)
        assertEquals(Screen.Welcome(WelcomeStep.Inviter, "삐뺘", "지우"), c.screen.value)
        c.welcomeDone(WelcomeStep.Inviter)
        assertEquals(Screen.Welcome(WelcomeStep.Contacts, "삐뺘", "지우"), c.screen.value)
        me("autonomy", """{"name":"삐뺘","readyAt":"2026-12-21T00:00:00Z"}""")
        c.welcomeDone(WelcomeStep.Contacts)
        assertEquals(Screen.Chat("삐뺘"), c.screen.value)
        // 다시 켜도 나오지 않는다.
        c.start()
        assertEquals(Screen.Chat("삐뺘"), c.screen.value)
    }

    @Test
    fun 초대_없이_번호를_인증하면_대기_신청됨이_되고_거둘_수_있다() = runBlocking {
        c.startWaitlist()
        fake.on("POST", "/v1/auth/phone/codes", """{"codeId":"c1","expiresIn":300,"resendIn":60}""")
        c.sendPhoneLoginCode("01012345678", "82")
        fake.on("POST", "/v1/waitlist", """{"token":"w1"}""")
        c.submitPhoneCode("123456")
        assertEquals(Screen.Invite(), c.screen.value)
        assertTrue(c.waitlisted.value)
        fake.on("DELETE", "/v1/waitlist", "", 204)
        c.leaveWaitlist()
        assertEquals(false, c.waitlisted.value)
    }
}

package app.pickleclone.protocol

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.TimeUnit

class SessionManagerTest {
    private lateinit var server: MockWebServer
    private lateinit var store: InMemorySessionStore
    private lateinit var manager: SessionManager

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        store = InMemorySessionStore()
        store.save(StoredSession("old-access", "old-refresh", "u1"))
        manager = SessionManager(PickleApi(server.url("/").toString()), store)
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    private fun json(body: String, code: Int = 200) =
        MockResponse().setResponseCode(code).setHeader("content-type", "application/json").setBody(body)

    @Test
    fun 동시_갱신은_서버를_한_번만_부르고_모두_같은_결과를_받는다() = runBlocking {
        // 응답을 늦춰 호출들이 겹치게 한다(고정 대기가 아니라 겹침을 만드는 지연).
        server.enqueue(json("""{"accessToken":"new-access","refreshToken":"new-refresh","expiresIn":900}""").setBodyDelay(300, TimeUnit.MILLISECONDS))
        val outcomes = (1..8).map { async(Dispatchers.IO) { manager.refresh("old-access") } }.awaitAll()
        assertEquals(1, server.requestCount)
        val expected = StoredSession("new-access", "new-refresh", "u1")
        assertTrue(outcomes.all { it == RefreshOutcome.Refreshed(expected) })
        assertEquals(expected, store.load())
        assertEquals("""{"refreshToken":"old-refresh"}""", server.takeRequest().body.readUtf8())
    }

    @Test
    fun 이미_갱신된_뒤_옛_토큰으로_오면_서버를_부르지_않는다() = runBlocking {
        server.enqueue(json("""{"accessToken":"a2","refreshToken":"r2"}"""))
        manager.refresh("old-access")
        val again = manager.refresh("old-access")
        assertEquals(1, server.requestCount)
        assertEquals(RefreshOutcome.Refreshed(StoredSession("a2", "r2", "u1")), again)
    }

    @Test
    fun 부른_쪽이_취소돼도_토큰_갱신은_끝까지_마친다() = runBlocking {
        val arrived = java.util.concurrent.CountDownLatch(1)
        val release = java.util.concurrent.CountDownLatch(1)
        server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
            override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): MockResponse {
                arrived.countDown()
                release.await(10, TimeUnit.SECONDS)
                return json("""{"accessToken":"new-access","refreshToken":"new-refresh"}""")
            }
        }
        val caller = async(Dispatchers.IO) { manager.refresh("old-access") }
        assertTrue(arrived.await(5, TimeUnit.SECONDS))
        caller.cancel()
        release.countDown()
        caller.join()
        assertEquals(StoredSession("new-access", "new-refresh", "u1"), store.load())
    }

    @Test
    fun 갱신_토큰이_거부되면_세션을_지우고_로그아웃_결과() = runBlocking {
        server.enqueue(json("""{"error":{"code":"invalid_refresh","message":"x"}}""", 401))
        assertEquals(RefreshOutcome.SignedOut, manager.refresh("old-access"))
        assertNull(store.load())
    }

    @Test
    fun 남이_끝낸_세션은_까닭을_알리고_본인_로그인이면_내린다() = runBlocking {
        server.enqueue(json("{\"error\":{\"code\":\"signed_out_limit\",\"message\":\"x\"}}", 401))
        assertEquals(RefreshOutcome.SignedOut, manager.refresh("old-access"))
        assertNull(store.load())
        assertEquals(SignOutReason.TooManyDevices, manager.signedOutBy.value)
        // 안내를 보기 전에 앱이 죽어도 새로 뜬 앱이 알린다.
        assertEquals(SignOutReason.TooManyDevices, SessionManager(PickleApi(server.url("/").toString()), store).signedOutBy.value)
        manager.dismissSignOutReason()
        assertNull(manager.signedOutBy.value)
    }

    @Test
    fun 까닭이_없는_거절은_알리지_않는다() = runBlocking {
        server.enqueue(json("{\"error\":{\"code\":\"invalid_refresh\",\"message\":\"x\"}}", 401))
        manager.refresh("old-access")
        assertNull(manager.signedOutBy.value)
    }

    @Test
    fun 로그아웃_삭제_갱신_거절은_지운_것을_알린다() = runBlocking {
        var cleared = 0
        manager.addOnCleared { cleared++ }
        server.enqueue(json("""{"error":{"code":"invalid_refresh","message":"x"}}""", 401))
        manager.refresh("old-access")
        assertEquals(1, cleared)
        manager.markDeleted("u1")
        assertEquals(2, cleared)
        store.save(StoredSession("a", "r", "u1"))
        server.enqueue(MockResponse().setResponseCode(204))
        manager.signOut()
        assertEquals(3, cleared)
    }

    private fun unwritable() = SessionManager(
        PickleApi(server.url("/").toString()),
        object : SessionStore by store {
            override fun save(session: StoredSession): Unit = error("쓰기 실패")
        },
    )

    @Test
    fun 세션을_저장하지_못하면_로그인_실패다() {
        assertFalse(unwritable().signIn(RedeemResponse("a", "r", user = UserSummary("u2", onboardingStep = "done"))))
    }

    @Test
    fun 갱신한_세션을_저장하지_못하면_지우고_로그아웃_결과() = runBlocking {
        server.enqueue(json("""{"accessToken":"a2","refreshToken":"r2"}"""))
        assertEquals(RefreshOutcome.SignedOut, unwritable().refresh("old-access"))
        assertNull(store.load())
    }

    @Test
    fun 서버_오류나_네트워크_실패에는_세션을_둔다() = runBlocking {
        server.enqueue(json("""{"error":{"code":"x"}}""", 503))
        assertEquals(RefreshOutcome.Unavailable, manager.refresh("old-access"))
        assertEquals("old-refresh", store.load()?.refreshToken)
        server.shutdown()
        assertEquals(RefreshOutcome.Unavailable, manager.refresh("old-access"))
        assertEquals("old-refresh", store.load()?.refreshToken)
    }

    @Test
    fun 인증_호출이_401이면_갱신_뒤_한_번_다시_부른다() = runBlocking {
        server.enqueue(json("""{"error":{"code":"token_expired"}}""", 401)) // me
        server.enqueue(json("""{"accessToken":"a2","refreshToken":"r2"}""")) // refresh
        server.enqueue(json("""{"user":{"id":"u1"},"pickle":null,"onboardingStep":"terms"}""")) // me again
        val api = PickleApi(server.url("/").toString())
        val m = SessionManager(api, store)
        val res = m.authorized { api.me(it) }
        assertTrue(res is ApiResult.Ok)
        assertEquals(3, server.requestCount)
        assertEquals("Bearer old-access", server.takeRequest().getHeader("Authorization"))
        server.takeRequest()
        assertEquals("Bearer a2", server.takeRequest().getHeader("Authorization"))
    }

    @Test
    fun 여러_호출이_동시에_401을_만나도_갱신은_한_번() = runBlocking {
        repeat(4) { server.enqueue(json("""{"error":{"code":"token_expired"}}""", 401).setBodyDelay(100, TimeUnit.MILLISECONDS)) }
        server.enqueue(json("""{"accessToken":"a2","refreshToken":"r2"}""").setBodyDelay(200, TimeUnit.MILLISECONDS))
        repeat(4) { server.enqueue(json("""{"user":{"id":"u1"},"pickle":null,"onboardingStep":"terms"}""")) }
        val api = PickleApi(server.url("/").toString())
        val m = SessionManager(api, store)
        val results = (1..4).map { async(Dispatchers.IO) { m.authorized { api.me(it) } } }.awaitAll()
        assertTrue(results.all { it is ApiResult.Ok })
        val paths = (1..server.requestCount).map { server.takeRequest().path }
        assertEquals(1, paths.count { it == "/v1/auth/refresh" })
    }
}

package app.pickleclone

import app.pickleclone.protocol.StoredSession
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

/** 계정 삭제 뒤 기기에서 지우기(명세 16 §7). */
class AccountDeletionTest {
    private lateinit var fake: FakeServer
    private lateinit var h: Harness
    private val c get() = h.controller

    @Before
    fun setUp() {
        fake = FakeServer()
        h = Harness(fake)
        h.store.save(StoredSession("a1", "r1", "u1"))
        h.store.setReadyPickleName("콩이")
    }

    @After
    fun tearDown() = fake.shutdown()

    private suspend fun wipedScreen() = withTimeout(2000) { c.screen.first { it == Screen.Invite(deleted = true) } }

    private fun assertWiped() {
        assertEquals(listOf("u1"), h.wiped.toList())
        assertNull(h.store.load())
        assertNull(h.store.readyPickleName())
    }

    @Test
    fun 접수하면_키와_저장한_것을_지운다() = runBlocking {
        fake.on("DELETE", "/v1/me", "{}", 202)
        assertEquals(DeleteOutcome.Accepted, c.deleteAccount("콩이"))
        wipedScreen()
        assertWiped()
        assertEquals("""{"pickleName":"콩이"}""", fake.requests.first { it.method == "DELETE" }.body.readUtf8())
    }

    @Test
    fun 다시_로그인이_필요하면_아무것도_지우지_않는다() = runBlocking {
        fake.on("DELETE", "/v1/me", """{"error":{"code":"reauth_required"}}""", 403)
        assertEquals(DeleteOutcome.Reauth, c.deleteAccount("콩이"))
        assertNotNull(h.store.load())
        assertEquals(emptyList<String>(), h.wiped.toList())
    }

    @Test
    fun 다른_기기는_account_deleted_를_받으면_지운다() = runBlocking {
        fake.on("GET", "/v1/me", """{"error":{"code":"account_deleted"}}""", 401)
        fake.on("POST", "/v1/auth/refresh", """{"error":{"code":"account_deleted"}}""", 401)
        c.start()
        wipedScreen()
        assertWiped()
    }

    @Test
    fun 응답을_못_받고_다시_로그인해_account_deleting_이면_접수된_것이다() = runBlocking {
        // 요청은 갔는데 응답이 끊긴다.
        fake.handler = { if (it.method == "DELETE") MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST) else null }
        assertEquals(DeleteOutcome.Failed, c.deleteAccount("콩이"))
        assertNotNull(h.store.load())
        fake.handler = null
        fake.on("POST", "/v1/auth/logout", "{}", 204)
        c.signOut(Screen.Login(inviteToken = null))
        h.store.setPendingVerifier("fixed-verifier")
        fake.on("POST", "/v1/auth/ticket/redeem", """{"error":{"code":"account_deleting"}}""", 409)
        c.open("${fake.baseUrl}/app/ticket?t=t1", restored = false)
        wipedScreen()
        assertEquals(listOf("u1"), h.wiped.toList())
    }
}

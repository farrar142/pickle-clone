package app.pickleclone.protocol

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ConnectFlowTest {
    private val server = MockWebServer().apply { start() }
    private val url = server.url("/").toString().trimEnd('/')
    private val store = InMemorySessionStore().apply { save(StoredSession("a1", "r1", "u1")) }
    private val api = PickleApi(url)
    private val flow = ConnectFlow(api, SessionManager(api, store), store, url) { "fixed-verifier" }
    private val back = "$url/app/connect?t=ticket-1"

    @After
    fun down() = server.shutdown()

    private fun answer(body: String, code: Int = 200) =
        server.enqueue(MockResponse().setResponseCode(code).setHeader("content-type", "application/json").setBody(body))

    private fun sent(): String = server.takeRequest().let { "${it.method} ${it.path} ${it.body.readUtf8()}".trim() }

    private fun started() = runBlocking {
        answer("""{"url":"https://accounts.example.test/consent"}""")
        assertEquals(ConnectStart.Open("https://accounts.example.test/consent"), flow.start(ConnectRequest(actionId = "act-1")))
        sent()
    }

    @Test
    fun `challenge 로 시작하고 돌아온 표를 verifier 로 끝낸다`() = runBlocking {
        assertEquals(
            """POST /v1/connections/google/start {"appChallenge":"${AppVerifier.challenge("fixed-verifier")}","actionId":"act-1"}""",
            started(),
        )
        answer("", 202)
        assertTrue(flow.onLink(back))
        assertEquals("""POST /v1/connections/google/complete {"ticket":"ticket-1","appVerifier":"fixed-verifier"}""", sent())
        assertNull(flow.problem.value)
        // 쓴 링크를 또 열어도 보내지 않는다.
        assertTrue(flow.onLink(back))
        assertEquals(2, server.requestCount)
    }

    @Test
    fun `Microsoft 는 제 주소로 시작하고 표의 앞머리로 알아 끝낸다`() = runBlocking {
        answer("""{"url":"https://accounts.example.test/consent"}""")
        flow.start(ConnectRequest(ConnectRequest.MICROSOFT))
        assertTrue(sent().startsWith("POST /v1/connections/microsoft/start "))
        answer("", 202)
        assertTrue(flow.onLink(back.replace("ticket-1", "ms.ticket-1")))
        assertEquals("""POST /v1/connections/microsoft/complete {"ticket":"ms.ticket-1","appVerifier":"fixed-verifier"}""", sent())
    }

    @Test
    fun `다른 주소는 받지 않는다`() = runBlocking {
        assertFalse(flow.onLink("$url/app/ticket?t=x"))
        assertFalse(flow.onLink("https://evil.example.test/app/connect?t=x"))
        assertFalse(flow.onLink(null))
        assertEquals(0, server.requestCount)
    }

    @Test
    fun `콜백의 오류는 알리고 끝내기를 보내지 않는다`() = runBlocking {
        started()
        assertTrue(flow.onLink("$url/app/connect?error=access_denied"))
        assertEquals(ConnectProblem.Denied, flow.problem.value)
        assertEquals(1, server.requestCount)
    }

    @Test
    fun `서버에 닿지 않으면 같은 링크로 다시 끝낼 수 있다`() = runBlocking {
        started()
        server.enqueue(MockResponse().setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.DISCONNECT_AFTER_REQUEST))
        flow.onLink(back)
        assertEquals(ConnectProblem.Network, flow.problem.value)
        assertEquals("fixed-verifier", store.connectVerifier())
    }

    @Test
    fun `실패 이벤트는 끝내기를 보낸 뒤에만 알린다`() = runBlocking {
        flow.onFailed("failed")
        assertNull(flow.problem.value)
        started()
        answer("", 202)
        flow.onLink(back)
        flow.onFailed("in_use")
        assertEquals(ConnectProblem.InUse, flow.problem.value)
    }

    @Test
    fun `MCP 연결은 같은 복귀 주소의 mcp 표로 끝내고 실패는 따로 알린다`() = runBlocking {
        answer("""{"url":"https://mcp.example.test/authorize"}""")
        assertEquals(ConnectStart.Open("https://mcp.example.test/authorize"), flow.startMcp("notion"))
        assertEquals("""POST /v1/mcp/notion/connect {"appChallenge":"${AppVerifier.challenge("fixed-verifier")}"}""", sent())
        answer("", 204)
        assertTrue(flow.onLink("$url/app/connect?t=mcp.ticket-1"))
        assertEquals("""POST /v1/mcp/complete {"ticket":"mcp.ticket-1","appVerifier":"fixed-verifier"}""", sent())
        assertEquals(1, flow.mcpRevision.value)
        assertFalse(flow.mcpFailed.value)

        answer("""{"url":"https://mcp.example.test/authorize"}""")
        flow.startMcp("notion")
        assertTrue(flow.onLink("$url/app/connect?error=mcp_access_denied"))
        assertTrue(flow.mcpFailed.value)
        assertNull(flow.problem.value)
    }

    @Test
    fun `금융 계좌 연결은 fin 표로 끝내고 실패는 따로 알린다`() = runBlocking {
        answer("""{"url":"https://finance.example.test/link"}""")
        assertEquals(ConnectStart.Open("https://finance.example.test/link"), flow.startFinance())
        assertEquals("""POST /v1/finance/start {"appChallenge":"${AppVerifier.challenge("fixed-verifier")}"}""", sent())
        answer("", 202)
        assertTrue(flow.onLink("$url/app/connect?t=fin.ticket-1"))
        assertEquals("""POST /v1/finance/complete {"ticket":"fin.ticket-1","appVerifier":"fixed-verifier"}""", sent())
        assertFalse(flow.financeFailed.value)

        answer("""{"url":"https://finance.example.test/link"}""")
        flow.startFinance()
        assertTrue(flow.onLink("$url/app/connect?error=finance_failed"))
        assertTrue(flow.financeFailed.value)
        assertNull(flow.problem.value)
    }

    @Test
    fun `목록과 바꾸는 호출`() = runBlocking {
        answer("""{"available":["google"],"connections":[{"id":"c1","provider":"google","accountEmail":"a@example.test","mailOn":true,"calendarOn":false,"status":"connected","sync":{"status":"reading","done":1,"total":5}}]}""")
        answer("{}")
        answer("", 202)
        answer("", 204)
        val got = (api.connections("a1") as ApiResult.Ok).value
        assertEquals(ConnectionSync("reading", 1, 5), got.connections.single().sync)
        api.switchConnection("a1", "c1", calendarOn = true)
        api.disconnect("a1", "c1", deleteMemories = true)
        api.cancelSync("a1", "c1")
        assertEquals("GET /v1/connections", sent())
        assertEquals("""PATCH /v1/connections/c1 {"calendarOn":true}""", sent())
        assertEquals("DELETE /v1/connections/c1?memories=delete", sent())
        assertEquals("POST /v1/connections/c1/sync/cancel {}", sent())
    }

    @Test
    fun `네이버는 기록과 서명만 보내고 실패 이벤트는 로그인 안내가 된다`() = runBlocking {
        answer("", 202)
        val record = buildJsonObject { put("id", "rec-1") }
        assertNull(flow.connectNaver(ConnectRequest(ConnectRequest.NAVER, actionId = "act-1"), "a@naver.com", record, "sig"))
        assertEquals("""POST /v1/connections/naver {"email":"a@naver.com","record":{"id":"rec-1"},"bind":"sig","actionId":"act-1"}""", sent())
        // 입력 화면을 떠난 뒤의 실패는 알림으로.
        flow.leaveNaver()
        flow.onFailed("auth", "naver")
        assertEquals(ConnectProblem.NaverLogin, flow.problem.value)
    }

    @Test
    fun `기다리는 입력 화면에는 그 로그인의 결과만 간다`() = runBlocking {
        val request = ConnectRequest(ConnectRequest.NAVER)
        answer("", 202)
        flow.connectNaver(request, "a@naver.com", buildJsonObject {}, "sig")
        // 다른 연결의 바뀜과 다른 공급자의 실패는 흘린다.
        flow.onUpdated()
        flow.onFailed("failed", "google")
        assertEquals(NaverAttempt.Waiting, flow.naver.value)
        flow.onFailed("auth", "naver")
        assertEquals(NaverAttempt.Failed(ConnectProblem.NaverLogin), flow.naver.value)
        assertNull(flow.problem.value)

        answer("", 202)
        flow.connectNaver(request, "a@naver.com", buildJsonObject {}, "sig")
        flow.onUpdated("naver")
        assertEquals(NaverAttempt.Done, flow.naver.value)
    }

    @Test
    fun `네이버 요청이 거절되면 코드를 돌려주고 뒤의 실패 이벤트를 알리지 않는다`() = runBlocking {
        answer("""{"error":{"code":"access_off","message":"x"}}""", 409)
        assertEquals(ConnectStart.Failed("access_off"), flow.connectNaver(ConnectRequest(ConnectRequest.NAVER), "a@naver.com", buildJsonObject {}, "sig"))
        flow.onFailed("failed")
        assertNull(flow.problem.value)
    }
}

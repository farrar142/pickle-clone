package app.pickleclone.protocol

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import java.util.concurrent.TimeUnit

class DeviceRequestsTest {
    private val server = MockWebServer()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    private lateinit var requests: DeviceRequests

    @Before
    fun setUp() {
        repeat(3) { server.enqueue(MockResponse().setResponseCode(204)) }
        server.start()
        val store = InMemorySessionStore("mine").also { it.save(StoredSession("a1", "r1", "u1")) }
        val api = PickleApi(server.url("/").toString().trimEnd('/'))
        val echo = DeviceTask { DeviceAnswer(true, it) }
        requests = DeviceRequests(api, SessionManager(api, store), store, scope, mapOf("echo" to echo))
    }

    @After
    fun tearDown() {
        scope.cancel()
        server.shutdown()
    }

    private fun request(id: String, device: String = "mine", kind: String = "echo") =
        ServerEvent.DeviceRequest(null, id, device, kind, JsonObject(mapOf("n" to JsonPrimitive(1))))

    private fun sent() = server.takeRequest(5, TimeUnit.SECONDS)!!.let { "${it.method} ${it.path} ${it.body.readUtf8()}" }

    @Test
    fun 내_기기_앞으로_온_것을_한_번만_하고_결과를_올린다() {
        requests.handle(request("other", device = "theirs"))
        requests.handle(request("q1"))
        assertEquals("""POST /v1/device-requests/q1 {"ok":true,"result":{"n":1}}""", sent())
        requests.handle(request("q1"))
        requests.handle(request("q2", kind = "unknown"))
        // q1 을 다시 올렸다면 여기서 q1 이 먼저 온다.
        assertEquals("""POST /v1/device-requests/q2 {"ok":false}""", sent())
    }
}

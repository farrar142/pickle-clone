package kr.co.sandcorp.pickle.protocol

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.Json
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

class BundleStoreTest {
    private lateinit var server: MockWebServer
    private lateinit var store: BundleStore

    /** 서버가 지금 내는 번들 본문. 같은 이름 안에서 바뀔 수 있다. */
    private var body = "v1"
    private var fetches = 0
    private val disk = InMemorySessionStore()

    @Before
    fun setUp() {
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                fetches++
                val etag = "\"$body\""
                return if (request.getHeader("If-None-Match") == etag) MockResponse().setResponseCode(304).setHeader("ETag", etag)
                else MockResponse().setBody(body).setHeader("ETag", etag)
            }
        }
        server.start()
        store = BundleStore(PickleApi(server.url("/").toString().trimEnd('/')), disk)
    }

    @After
    fun tearDown() = server.shutdown()

    @Test
    fun 같은_연결에서는_한_번만_확인한다() = runBlocking {
        assertEquals("v1", store.get("task-card@1", 1))
        assertEquals("v1", store.get("task-card@1", 1))
        assertEquals(1, fetches)
    }

    @Test
    fun 연결이_새로_붙으면_바뀐_번들을_받는다() = runBlocking {
        assertEquals("v1", store.get("task-card@1", 1))
        body = "v2" // 서버가 같은 이름 안에서 번들을 고쳐 올렸다
        assertEquals("v1", store.get("task-card@1", 1))
        assertEquals("v2", store.get("task-card@1", 2))
    }

    @Test
    fun 안_바뀌었으면_가진_것을_쓴다() = runBlocking {
        assertEquals("v1", store.get("task-card@1", 1))
        assertEquals("v1", store.get("task-card@1", 2))
        assertEquals(2, fetches)
    }

    /** #119: 웹 일 카드의 번들을 받은 뒤 앱을 끄고, 오프라인으로 처음부터 열어도 카드를 그릴 번들이 있다. */
    @Test
    fun 받아_둔_번들은_앱을_다시_오프라인으로_열어도_있다() = runBlocking {
        assertEquals("v1", store.get("task-card@1", 1))
        val offlineUrl = server.url("/").toString().trimEnd('/')
        server.shutdown() // 비행기 모드
        val cold = BundleStore(PickleApi(offlineUrl), disk) // 앱을 새로 연다(메모리는 비었다)
        assertEquals("v1", cold.get("task-card@1", 0))
    }

    @Test
    fun 기기에_둔_번들도_연결되면_다시_확인한다() = runBlocking {
        assertEquals("v1", store.get("task-card@1", 1))
        body = "v2"
        val next = BundleStore(PickleApi(server.url("/").toString().trimEnd('/')), disk)
        assertEquals("v2", next.get("task-card@1", 1))
    }

    /** 실패 경로 셋이 보내는 patch 를 실시간으로만 적용한 상태와, 서버가 저장한 상태(다시 불러온 것)가 같다. */
    @Test
    fun 실패_patch_만_적용한_카드는_다시_불러온_카드와_같다() {
        val created = Json.parseToJsonElement("""{"title":"t","status":"running","currentLabel":null,"startedAt":"2026-12-21T04:00:00.000Z","finishedAt":null,"steps":[]}""")
        val ops = Json.parseToJsonElement("""[{"op":"replace","path":"/status","value":"failed"},{"op":"replace","path":"/finishedAt","value":"2026-12-21T04:01:00.000Z"}]""") as JsonArray
        val reloaded: JsonElement = Json.parseToJsonElement("""{"title":"t","status":"failed","currentLabel":null,"startedAt":"2026-12-21T04:00:00.000Z","finishedAt":"2026-12-21T04:01:00.000Z","steps":[]}""")
        val tracker = CardTracker()
        tracker.loadSnapshot("c1", created, 5)
        tracker.onPatch("c1", 6, ops)
        assertEquals(reloaded, tracker.snapshot("c1")!!.state)
    }
}

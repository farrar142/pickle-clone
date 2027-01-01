package app.pickleclone.protocol

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** 오프라인으로 열었을 때(S23): 지난 대화를 보이고, 보낸 글은 바로 말풍선으로 남았다가 연결되면 나간다. */
class ChatOfflineStartTest {
    private lateinit var server: MockWebServer
    private lateinit var scope: CoroutineScope
    private lateinit var store: InMemorySessionStore
    private lateinit var transport: FakeTransport
    private lateinit var api: PickleApi

    @Volatile private var down = true
    private val retry = Channel<Unit>(Channel.UNLIMITED)
    private val history = """{"messages":[{"id":"m1","seq":7,"role":"pickle","kind":"text","body":{"text":"지난 대화"},"createdAt":"t"},{"id":"m2","seq":8,"role":"pickle","kind":"card","body":{"cardId":"c1","bundleRef":"task-card@1","state":{"status":"failed"},"eventSeq":8},"createdAt":"t"}],"lastEventId":8}"""

    @Before
    fun setUp() {
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse =
                if (down) MockResponse().setResponseCode(503) else MockResponse().setBody(history)
        }
        server.start()
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        store = InMemorySessionStore().also { it.save(StoredSession("a1", "r1", "u1")) }
        transport = FakeTransport()
        api = PickleApi(server.url("/").toString().trimEnd('/'))
    }

    @After
    fun tearDown() {
        scope.cancel()
        server.shutdown()
    }

    private fun engine(): ChatEngine = ChatEngine(api, SessionManager(api, store), transport, scope, newClientId = { "cid-1" }, backoff = { retry.receive() }, cache = StoreChatCache(store))

    private fun wait(block: suspend () -> Unit): Unit = runBlocking { withTimeout(5000) { block() } }

    @Test
    fun 한_번_받아_둔_대화는_오프라인으로_열어도_보인다() = wait {
        down = false
        val first = engine().also { it.start() }
        transport.next().hello(8)
        first.state.first { it.loaded && it.items.size == 2 }

        down = true
        val cold = engine().also { it.start() }
        val s = cold.state.first { it.connection == ConnectionState.Offline }
        assertEquals(listOf<String?>("지난 대화", null), s.items.map { it.text })
        assertTrue(s.loaded)
        assertEquals("failed", s.cards["c1"]!!.state.toString().substringAfter("status\":\"").substringBefore("\""))
    }

    @Test
    fun 오프라인에서_보낸_글은_돌려주고_연결된_뒤_다시_보내면_나간다() = wait {
        val e = engine().also { it.start() }
        e.state.first { it.connection == ConnectionState.Offline }
        e.send("안녕")
        val back = e.state.first { it.rejected == "cid-1" }
        assertTrue(back.rejectedOffline)
        assertTrue(back.items.single().failed)
        assertEquals("안녕", back.items.single().text)

        down = false
        retry.trySend(Unit)
        val c = transport.next()
        c.hello(8)
        // 서버 목록이 들어와도 돌려준 말의 말풍선은 사라지지 않는다.
        e.state.first { it.connection == ConnectionState.Online && it.items.size == 3 }
        assertTrue("붙어도 저절로 보내지 않는다", c.sent.isEmpty())
        e.send("안녕")
        e.state.first { it.items.any { i -> i.pending } }
        assertEquals(ClientMessages.send("cid-1", "안녕"), c.sent.single())
        c.say("""{"type":"message.ack","ts":"t","payload":{"clientId":"cid-1","messageId":"u1"}}""")
        val done = e.state.first { it.items.any { i -> i.messageId == "u1" } }
        assertFalse(done.items.first { it.messageId == "u1" }.pending)
        assertEquals(3, done.items.size)
    }

    @Test
    fun 연결된_동안_실시간으로_온_카드도_오프라인으로_열면_보인다() = wait {
        down = false
        val first = engine().also { it.start() }
        val c = transport.next()
        c.hello(8)
        first.state.first { it.loaded && it.items.size == 2 }
        c.say("""{"id":9,"type":"message.created","ts":"t","payload":{"message":{"id":"m3","seq":9,"role":"pickle","kind":"card","body":{"cardId":"c2","bundleRef":"task-card@1"},"createdAt":"t"}}}""")
        c.say("""{"id":10,"type":"card.created","ts":"t","payload":{"cardId":"c2","messageId":"m3","bundleRef":"task-card@1","state":{"status":"failed"}}}""")
        first.state.first { it.cards.containsKey("c2") && it.items.size == 3 }

        down = true // 앱을 끄고(연결 끊김 처리 없이) 오프라인으로 새로 연다
        val cold = engine().also { it.start() }
        val s = cold.state.first { it.connection == ConnectionState.Offline }
        assertEquals(3, s.items.size)
        assertTrue(s.cards.containsKey("c2"))
    }
}

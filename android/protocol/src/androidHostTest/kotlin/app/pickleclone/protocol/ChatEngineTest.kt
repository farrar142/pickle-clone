package app.pickleclone.protocol

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.job
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList

/** 가짜 소켓. 엔진이 붙을 때마다 한 줄이 생기고, 시험이 서버 쪽에서 말을 걸거나 끊는다. */
class FakeTransport : ChatTransport {
    class Conn(val after: Long?, val token: String, val listener: ChatTransport.Listener) : ChatTransport.Connection {
        val sent = CopyOnWriteArrayList<String>()

        @Volatile var closed = false

        override fun send(text: String): Boolean = if (closed) false else sent.add(text)

        override fun close(code: Int, reason: String) {
            closed = true
        }

        fun say(json: String) = listener.onText(json)

        fun hello(last: Long, status: String? = null) =
            say("""{"type":"hello","ts":"t","payload":{"lastEventId":$last,"serverTime":"t","status":${status?.let { JsonPrimitive(it).toString() } ?: "null"}}}""")

        fun drop() = listener.onFailure(RuntimeException("끊김"))

        fun close4401() = listener.onClosed(CLOSE_TOKEN_EXPIRED, "token_expired")
    }

    val conns = CopyOnWriteArrayList<Conn>()
    private val waiters = java.util.concurrent.LinkedBlockingQueue<Conn>()

    override fun connect(after: Long?, accessToken: String, listener: ChatTransport.Listener): ChatTransport.Connection {
        val c = Conn(after, accessToken, listener)
        conns += c
        waiters.put(c)
        return c
    }

    /** 다음 연결이 생길 때까지(사건) 기다린다. */
    fun next(): Conn = waiters.poll(5, java.util.concurrent.TimeUnit.SECONDS) ?: error("연결이 안 생겼다")
}

fun created(id: Long, msgId: String, role: String, text: String, seq: Long = id) =
    """{"id":$id,"type":"message.created","ts":"t","payload":{"message":{"id":"$msgId","seq":$seq,"role":"$role","kind":"text","body":{"text":${JsonPrimitive(text)}},"createdAt":"t"}}}"""

class ChatEngineTest {
    private lateinit var server: MockWebServer
    private lateinit var scope: CoroutineScope
    private lateinit var store: InMemorySessionStore
    private lateinit var transport: FakeTransport
    private lateinit var engine: ChatEngine
    private val refreshCalls = CopyOnWriteArrayList<String>()
    private var history = """{"messages":[],"lastEventId":0}"""

    /** `before` 가 있는 목록 요청의 답. */
    @Volatile private var olderPage: (before: Long) -> MockResponse = { MockResponse().setResponseCode(404) }
    /** `around`·`after` 가 있는 목록 요청의 답. */
    @Volatile private var windowPage: (name: String, seq: Long) -> MockResponse = { _, _ -> MockResponse().setResponseCode(404) }
    private var ids = 0
    private val outboxStore = InMemoryOutboxStore()
    private val cached = kotlinx.coroutines.flow.MutableStateFlow<ChatSnapshot?>(null)
    private val cache = object : ChatCache {
        override fun load() = cached.value

        override fun save(snapshot: ChatSnapshot?) {
            cached.value = snapshot
        }
    }
    @Volatile private var hold = false
    @Volatile private var features: String? = null
    private val answerTimeouts = kotlinx.coroutines.channels.Channel<Unit>(kotlinx.coroutines.channels.Channel.UNLIMITED)
    private val confirmTimeouts = kotlinx.coroutines.channels.Channel<Unit>(kotlinx.coroutines.channels.Channel.UNLIMITED)
    private val sendTimeouts = kotlinx.coroutines.channels.Channel<Unit>(kotlinx.coroutines.channels.Channel.UNLIMITED)
    private val gate = kotlinx.coroutines.channels.Channel<Unit>(kotlinx.coroutines.channels.Channel.UNLIMITED)

    @Before
    fun setUp() {
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path!!.startsWith("/v1/messages") -> listOf("around", "after")
                    .firstNotNullOfOrNull { name -> request.requestUrl!!.queryParameter(name)?.let { windowPage(name, it.toLong()) } }
                    ?: request.requestUrl!!.queryParameter("before")?.let { olderPage(it.toLong()) }
                    ?: MockResponse().setBody(history)
                request.path == "/v1/features" -> features?.let { MockResponse().setBody(it) } ?: MockResponse().setResponseCode(404)
                request.path == "/v1/auth/refresh" -> {
                    refreshCalls += request.body.readUtf8()
                    MockResponse().setBody("""{"accessToken":"a2","refreshToken":"r2"}""")
                }
                else -> MockResponse().setResponseCode(404)
            }
        }
        server.start()
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        store = InMemorySessionStore().also { it.save(StoredSession("a1", "r1", "u1")) }
        transport = FakeTransport()
        val api = PickleApi(server.url("/").toString().trimEnd('/'))
        engine = ChatEngine(api, SessionManager(api, store), transport, scope, outboxStore, newClientId = { "cid-${++ids}" }, cache = cache, backoff = { if (hold) gate.receive() }, answerTimeout = { answerTimeouts.receive() }, confirmTimeout = { confirmTimeouts.receive() }, sendTimeout = { sendTimeouts.receive() })
    }

    @After
    fun tearDown() {
        scope.cancel()
        server.shutdown()
    }

    private fun wait(block: suspend () -> Unit): Unit = runBlocking { withTimeout(5000) { block() } }

    private fun texts() = engine.state.value.items.map { it.text }

    private suspend fun until(pred: (ChatState) -> Boolean) = engine.state.first(pred)

    /** 멈춘 엔진이 띄운 일이 다 끝날 때까지. */
    private suspend fun settled() = scope.coroutineContext.job.children.toList().joinAll()

    @Test
    fun 시작_전에_멈춰도_다음_시작은_붙는다() = wait {
        engine.stop()
        engine.start()
        transport.next()
        Unit
    }

    @Test
    fun 멈추면_받던_목록도_함께_끝난다() = wait {
        val arrived = java.util.concurrent.CountDownLatch(1)
        val release = java.util.concurrent.CountDownLatch(1)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                arrived.countDown()
                release.await(10, java.util.concurrent.TimeUnit.SECONDS)
                return MockResponse().setBody(history)
            }
        }
        engine.start()
        arrived.await()
        engine.stop()
        try {
            settled()
        } finally {
            release.countDown()
        }
    }

    @Test
    fun 멈추면_받아_둔_카드도_비운다() = wait {
        history = """{"messages":[],"openCards":[{"cardId":"p1","bundleRef":"permission-card@1","state":{"status":"open"},"eventSeq":3}],"lastEventId":5}"""
        engine.start()
        transport.next()
        until { it.openCards.isNotEmpty() }
        engine.stop()
        settled()
        assertTrue(engine.cards.all().isEmpty())
    }

    @Test
    fun 시작하면_목록을_받고_그_번호로_붙는다() = wait {
        history = """{"messages":[{"id":"m1","seq":7,"role":"pickle","kind":"text","body":{"text":"안녕"},"createdAt":"t"}],"lastEventId":7}"""
        engine.start()
        val c = transport.next()
        assertEquals(7L, c.after)
        assertEquals("a1", c.token)
        assertEquals(listOf<String?>("안녕"), texts())
    }

    @Test
    fun 범위_밖의_답할_카드를_받아_두고_패치로_닫는다() = wait {
        history = """{"messages":[],"openCards":[{"cardId":"p1","bundleRef":"permission-card@1","state":{"status":"open"},"eventSeq":3}],"lastEventId":5}"""
        engine.start()
        val c = transport.next()
        assertEquals(listOf("p1"), until { it.openCards.isNotEmpty() }.openCards)
        c.hello(5)
        c.say("""{"id":6,"type":"card.patch","ts":"t","payload":{"cardId":"p1","ops":[{"op":"replace","path":"/status","value":"answered"}]}}""")
        until { it.cards["p1"]?.state.toString().contains("answered") }
        Unit
    }

    @Test
    fun artifact_created_는_보관함_흐름으로_나가고_이미_처리한_번호는_버린다() = wait {
        history = """{"messages":[],"lastEventId":5}"""
        val got = java.util.concurrent.LinkedBlockingQueue<Artifact>()
        val job = scope.launch(start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) { engine.artifacts.collect { got.put(it) } }
        engine.start()
        val c = transport.next()
        c.hello(5)
        c.say("""{"id":5,"type":"artifact.created","ts":"t","payload":{"artifact":{"id":"old","name":"옛.md","mime":"text/markdown","size":1,"createdAt":"t"}}}""")
        c.say("""{"id":6,"type":"artifact.created","ts":"t","payload":{"artifact":{"id":"new","name":"새.md","mime":"text/markdown","size":10,"createdAt":"t"}}}""")
        assertEquals("new", got.poll(5, java.util.concurrent.TimeUnit.SECONDS)!!.id)
        assertTrue(got.isEmpty())
        job.cancel()
    }

    @Test
    fun autonomy_changed_는_새_값을_흘린다() = wait {
        history = """{"messages":[],"lastEventId":5}"""
        val got = java.util.concurrent.LinkedBlockingQueue<String>()
        val job = scope.launch(start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) { engine.autonomy.collect { got.put(it) } }
        engine.start()
        val c = transport.next()
        c.hello(5)
        c.say("""{"id":6,"type":"autonomy.changed","ts":"t","payload":{"autonomy":"ask_when_needed"}}""")
        assertEquals("ask_when_needed", got.poll(5, java.util.concurrent.TimeUnit.SECONDS))
        job.cancel()
    }

    @Test
    fun 기기_요청_이벤트를_흘린다() = wait {
        val got = java.util.concurrent.LinkedBlockingQueue<String>()
        val job = scope.launch(start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) { engine.deviceRequests.collect { got.put("${it.requestId} ${it.deviceId} ${it.kind}") } }
        engine.start()
        val c = transport.next()
        c.hello(0)
        c.say("""{"type":"device.request","ts":"t","payload":{"requestId":"q1","deviceId":"d1","kind":"calendar.read","params":{}}}""")
        assertEquals("q1 d1 calendar.read", got.poll(5, java.util.concurrent.TimeUnit.SECONDS))
        job.cancel()
    }

    @Test
    fun 연락처와_용건_이벤트를_흘린다() = wait {
        history = """{"messages":[],"lastEventId":5}"""
        val got = java.util.concurrent.LinkedBlockingQueue<String>()
        val contacts = scope.launch(start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) { engine.contactsChanged.collect { got.put("contacts") } }
        val peer = scope.launch(start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) { engine.peerChanged.collect { got.put(it) } }
        engine.start()
        val c = transport.next()
        c.hello(5)
        c.say("""{"id":6,"type":"contacts.changed","ts":"t","payload":{}}""")
        assertEquals("contacts", got.poll(5, java.util.concurrent.TimeUnit.SECONDS))
        c.say("""{"id":7,"type":"peer.changed","ts":"t","payload":{"errandId":"e1"}}""")
        assertEquals("e1", got.poll(5, java.util.concurrent.TimeUnit.SECONDS))
        contacts.cancel()
        peer.cancel()
    }

    @Test
    fun 이미_처리한_번호의_이벤트는_버린다() = wait {
        history = """{"messages":[],"lastEventId":5}"""
        engine.start()
        val c = transport.next()
        c.hello(5)
        c.say(created(5, "old", "pickle", "옛날"))
        c.say(created(6, "m6", "pickle", "여섯"))
        c.say(created(6, "m6", "pickle", "여섯")) // 같은 번호 두 번
        c.say(created(7, "m7", "pickle", "일곱"))
        until { it.lastEventId == 7L && it.items.size == 2 }
        assertEquals(listOf<String?>("여섯", "일곱"), texts())
    }

    @Test
    fun 끊기면_마지막_번호로_다시_붙고_놓친_것은_한_번씩만_온다() = wait {
        engine.start()
        val first = transport.next()
        first.hello(0)
        first.say(created(1, "m1", "pickle", "하나"))
        until { it.lastEventId == 1L }
        first.drop()
        val second = transport.next()
        assertEquals(1L, second.after)
        // 서버가 after=1 이후를 재생한다 — 겹치는 1번이 또 와도 중복되지 않는다
        second.hello(3)
        second.say(created(1, "m1", "pickle", "하나"))
        second.say(created(2, "m2", "pickle", "둘"))
        second.say(created(3, "m3", "pickle", "셋"))
        until { it.lastEventId == 3L && it.items.size == 3 }
        assertEquals(listOf<String?>("하나", "둘", "셋"), texts())
    }

    @Test
    fun 받아쓴_구간은_말과_함께_보낸다() = wait {
        engine.start()
        val conn = transport.next()
        conn.hello(0)
        until { it.connection == ConnectionState.Online }
        engine.send(" 내일 치과 ", dictated = listOf(DictatedSpan(0, 5)))
        until { it.items.isNotEmpty() }
        assertEquals(ClientMessages.send("cid-1", "내일 치과", dictated = listOf(DictatedSpan(0, 5))), conn.sent.single())
    }

    @Test
    fun 끊긴_동안_보낸_말은_돌려주고_다시_보내면_같은_clientId_를_쓴다() = wait {
        hold = true
        engine.start()
        val first = transport.next()
        first.hello(0)
        first.drop()
        until { it.connection == ConnectionState.Offline }
        engine.send("오프라인에서 쓴 말")
        val back = until { it.rejected == "cid-1" }
        assertTrue(back.rejectedOffline)
        assertTrue(back.items.single().failed)
        assertEquals(emptyList<OutboxEntry>(), outboxStore.load())
        engine.discard("cid-1")
        until { it.items.isEmpty() }
        gate.trySend(Unit)
        val second = transport.next()
        second.hello(0)
        until { it.connection == ConnectionState.Online }
        assertTrue("붙어도 저절로 보내지 않는다", second.sent.isEmpty())
        engine.send("오프라인에서 쓴 말")
        until { it.items.size == 1 }
        assertEquals(ClientMessages.send("cid-1", "오프라인에서 쓴 말"), second.sent.single())
    }

    @Test
    fun 답을_받기_전에_끊긴_말은_돌려주고_다시_보내도_한_말이다() = wait {
        hold = true
        engine.start()
        val first = transport.next()
        first.hello(0)
        until { it.connection == ConnectionState.Online }
        engine.send("가", listOf(photo))
        until { it.items.size == 1 }
        first.drop()
        val back = until { it.rejected == "cid-1" }
        assertTrue(back.rejectedOffline)
        assertEquals(listOf(photo), back.items.single().attachments)
        assertEquals(emptyList<OutboxEntry>(), outboxStore.load())
        gate.trySend(Unit)
        val second = transport.next()
        second.hello(0)
        until { it.connection == ConnectionState.Online }
        assertTrue(second.sent.isEmpty())
        // 입력창에 못 돌려줘 말풍선이 남아 있어도 같은 말을 다시 보내면 하나다.
        engine.send("가", listOf(photo))
        until { it.items.single().pending }
        second.say("""{"type":"message.ack","ts":"t","payload":{"clientId":"cid-1","messageId":"u1"}}""")
        until { it.items.single().messageId == "u1" }
    }

    @Test
    fun 붙는_중에_쓴_말은_붙지_못하면_돌려준다() = wait {
        engine.start()
        val first = transport.next()
        engine.send("가")
        until { it.items.size == 1 }
        first.drop()
        assertTrue(until { it.rejected == "cid-1" }.rejectedOffline)
        assertEquals(emptyList<OutboxEntry>(), outboxStore.load())
    }

    @Test
    fun 응답이_없는_말은_확인_필요로_두고_같은_clientId_로_다시_보낸다() = wait {
        engine.start()
        val c = transport.next()
        c.hello(0)
        until { it.connection == ConnectionState.Online }
        engine.send("가")
        until { it.items.size == 1 }
        sendTimeouts.send(Unit)
        until { it.items.single().unconfirmed }
        engine.retry("cid-1")
        until { !it.items.single().unconfirmed }
        assertEquals(listOf(ClientMessages.send("cid-1", "가"), ClientMessages.send("cid-1", "가")), c.sent.toList())
        c.say("""{"type":"message.ack","ts":"t","payload":{"clientId":"cid-1","messageId":"u1"}}""")
        until { it.receipts["u1"] == RECEIPT_SENT }
        // 읽음 뒤에 늦게 온 전달은 되돌리지 않는다.
        c.say("""{"type":"message.receipt","ts":"t","payload":{"messageIds":["u1"],"state":"read"}}""")
        c.say("""{"type":"message.receipt","ts":"t","payload":{"messageIds":["u1"],"state":"delivered"}}""")
        c.say("""{"type":"status.changed","ts":"t","payload":{"text":"끝"}}""")
        assertEquals(RECEIPT_READ, until { it.status == "끝" }.receipts["u1"])
    }

    @Test
    fun 거절된_말은_알리고_거두면_말풍선이_없다() = wait {
        engine.start()
        val c = transport.next()
        c.hello(0)
        until { it.connection == ConnectionState.Online }
        engine.send("가")
        until { it.items.size == 1 }
        c.say("""{"type":"error","ts":"t","payload":{"code":"rate_limited","clientId":"cid-1"}}""")
        assertEquals("cid-1", until { it.rejected != null }.rejected)
        engine.discard("cid-1")
        until { it.items.isEmpty() && it.rejected == null }
        Unit
    }

    @Test
    fun 상태는_내_마지막_말에_붙고_알림이_없으면_뒤의_답으로_읽음을_안다() {
        fun item(key: String, role: String, id: String? = key, pending: Boolean = false) =
            ChatItem(key, id, null, role, "text", JsonObject(emptyMap()), null, pending = pending)
        val mine = item("a", "user")
        assertEquals("a" to SendState.Sent, lastSendState(listOf(mine), emptyMap(), true))
        assertEquals("a" to SendState.Read, lastSendState(listOf(mine, item("p", "pickle")), emptyMap(), true))
        // 알림이 있으면 알림이 먼저다: 앞선 답이 끝나기를 기다리는 말은 전달에 머문다.
        assertEquals("a" to SendState.Delivered, lastSendState(listOf(mine, item("p", "pickle")), mapOf("a" to RECEIPT_DELIVERED), true))
        val waiting = item("b", "user", id = null, pending = true)
        assertEquals("b" to SendState.Queued, lastSendState(listOf(mine, waiting), emptyMap(), false))
        assertEquals("b" to SendState.Sending, lastSendState(listOf(mine, waiting), emptyMap(), true))
        assertNull(lastSendState(listOf(waiting.copy(unconfirmed = true)), emptyMap(), true))
    }

    @Test
    fun 내_말은_ack_와_message_created_의_순서와_상관없이_한_줄() = wait {
        engine.start()
        val c = transport.next()
        c.hello(0)
        engine.send("가")
        until { it.items.size == 1 }
        // created 가 ack 보다 먼저
        c.say(created(1, "u1", "user", "가"))
        c.say("""{"type":"message.ack","ts":"t","payload":{"clientId":"cid-1","messageId":"u1"}}""")
        until { it.items.size == 1 && it.items[0].messageId == "u1" && !it.items[0].pending }
        assertEquals(listOf<String?>("가"), texts())
        // ack 가 created 보다 먼저
        engine.send("나")
        until { it.items.size == 2 }
        c.say("""{"type":"message.ack","ts":"t","payload":{"clientId":"cid-2","messageId":"u2"}}""")
        c.say(created(2, "u2", "user", "나"))
        until { it.lastEventId == 2L && it.items.size == 2 && it.items.none { i -> i.pending } }
        assertEquals(listOf<String?>("가", "나"), texts())
        assertTrue(engine.state.value.items.none { it.pending })
    }

    @Test
    fun 바뀐_말풍선은_가진_것만_바꾸고_없는_것은_덧붙이지_않는다() = wait {
        engine.start()
        val c = transport.next()
        c.hello(0)
        c.say(created(1, "p1", "pickle", "가"))
        until { it.items.size == 1 }
        c.say(created(2, "p0", "pickle", "옛말", 0).replace("message.created", "message.updated"))
        c.say(created(3, "p1", "pickle", "나", 1).replace("message.created", "message.updated"))
        // lastEventId 는 말풍선보다 먼저 바뀌므로 내용을 기다린다.
        until { s -> s.items.map { it.text } == listOf("나") }
        assertEquals(3L, engine.state.value.lastEventId)
    }

    @Test
    fun 만료로_4401_이면_갱신한_뒤_마지막_번호로_새_토큰으로_붙는다() = wait {
        engine.start()
        val first = transport.next()
        first.hello(0)
        first.say(created(1, "m1", "pickle", "하나"))
        until { it.lastEventId == 1L }
        first.close4401()
        val second = transport.next()
        assertEquals(1, refreshCalls.size)
        assertEquals("a2", second.token)
        assertEquals(1L, second.after)
    }

    @Test
    fun 갱신도_거부되면_로그아웃_알림() = wait {
        engine.start()
        val first = transport.next()
        first.hello(0)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) = MockResponse().setResponseCode(401).setBody("""{"error":{"code":"unauthorized"}}""")
        }
        val signedOut = scope.async(start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) { engine.events.first { it == ChatEvent.SignedOut } }
        first.close4401()
        signedOut.await()
        assertNull(store.load())
    }

    @Test
    fun 상태_줄은_이벤트로_바뀌고_끊기면_지운다() = wait {
        hold = true
        engine.start()
        val c = transport.next()
        c.hello(0, status = "생각 중...")
        until { it.status == "생각 중..." }
        c.say("""{"type":"status.changed","ts":"t","payload":{"text":"입력 중…"}}""")
        until { it.status == "입력 중…" }
        c.say("""{"type":"status.changed","ts":"t","payload":{"text":null}}""")
        until { it.status == null && it.connection == ConnectionState.Online }
        c.say("""{"type":"status.changed","ts":"t","payload":{"text":"다시"}}""")
        until { it.status == "다시" }
        c.drop()
        until { it.status == null && it.connection == ConnectionState.Offline }
        gate.trySend(Unit)
    }

    @Test
    fun 선택을_고르면_바로_표시하고_choice_select_를_보낸다_끊겼으면_붙은_뒤_한_번() = wait {
        history = """{"messages":[{"id":"ch1","seq":1,"role":"pickle","kind":"choice","body":{"purpose":"autonomy","text":"q","options":[{"id":"a","title":"A","description":"d"},{"id":"b","title":"B","description":"d"}]},"createdAt":"t"}],"lastEventId":1}"""
        engine.start()
        val c = transport.next()
        c.hello(1)
        engine.choose("ch1", "b")
        until { it.items.single().choice?.selected == "b" }
        assertEquals(ClientMessages.choose("ch1", "b"), c.sent.single())
        // 이미 고른 카드는 다시 고를 수 없다
        engine.choose("ch1", "a")
        engine.send("끝") // 앞의 선택이 처리된 뒤에야 이 말이 처리된다
        until { it.items.size == 2 }
        assertEquals("b", engine.state.value.items.first().choice?.selected)
        assertEquals(2, c.sent.size) // choice.select 하나 + 방금 보낸 말(재선택은 조용히 서버가 무시하지만 보내진 않는다)
    }

    @Test
    fun 못_보낸_말은_저장돼_다시_켜도_보내는_중으로_남고_붙으면_같은_clientId_로_보낸다() = wait {
        outboxStore.save(listOf(OutboxEntry("cid-old", "껐다 켜기 전에 쓴 말")))
        engine.start()
        val c = transport.next()
        until { it.loaded }
        assertTrue(engine.state.value.items.single().pending)
        c.hello(0)
        until { it.connection == ConnectionState.Online }
        assertEquals(ClientMessages.send("cid-old", "껐다 켜기 전에 쓴 말"), c.sent.single())
        c.say("""{"type":"message.ack","ts":"t","payload":{"clientId":"cid-old","messageId":"u9"}}""")
        until { it.items.single().messageId == "u9" }
        assertEquals(emptyList<OutboxEntry>(), outboxStore.load()) // ack 뒤에는 보관함에서 빠진다
    }

    @Test
    fun 답장은_고른_말의_id_를_실어_보내고_되돌리면_그_뒤가_화면과_기기에서_사라진다() = wait {
        fun message(id: String, seq: Long, role: String, text: String) =
            """{"id":"$id","seq":$seq,"role":"$role","kind":"text","body":{"text":"$text"},"createdAt":"t"}"""
        history = """{"messages":[${message("m1", 1, "user", "첫 말")},${message("m2", 2, "pickle", "둘째")},${message("m3", 3, "user", "셋째")}],"lastEventId":3}"""
        engine.start()
        val c = transport.next()
        c.hello(3)
        until { it.items.size == 3 }

        engine.reply(engine.state.value.items[1])
        until { it.replying?.messageId == "m2" }
        engine.send("그거 말인데")
        val sent = until { it.items.size == 4 }
        assertNull(sent.replying)
        assertEquals("둘째", sent.items.last().replyTo?.text)
        assertEquals("m2", outboxStore.load().single().replyTo?.messageId)
        assertTrue(c.sent.last().contains(""""replyTo":"m2""""))

        // 고른 말이 지워지는 구간이면 고르기도 풀린다. 아직 안 닿은 내 말은 남는다.
        engine.reply(engine.state.value.items[2])
        c.say("""{"id":4,"type":"messages.rewound","ts":"t","payload":{"fromSeq":2}}""")
        val rewound = until { s -> s.items.none { it.seq == 3L } }
        assertEquals(listOf("첫 말", "그거 말인데"), rewound.items.map { it.text })
        assertNull(rewound.replying)
        // 기기 보관은 화면 상태를 바꾼 뒤에 쓴다.
        cached.first { saved -> saved?.messages?.map { it.id } == listOf("m1") }
    }

    @Test
    fun 쓴_말은_바로_보관함에_저장된다() = wait {
        engine.start()
        transport.next()
        engine.send("저장")
        until { it.items.isNotEmpty() }
        assertEquals(listOf(OutboxEntry("cid-1", "저장")), outboxStore.load())
    }

    @Test
    fun 서버가_받지_않으면_실패로_표시하고_눌러서_다시_보낸다() = wait {
        engine.start()
        val c = transport.next()
        c.hello(0)
        engine.send("한도")
        until { it.items.size == 1 }
        c.say("""{"type":"error","ts":"t","payload":{"code":"rate_limited","clientId":"cid-1"}}""")
        until { it.items.single().failed }
        assertFalse(engine.state.value.items.single().pending)
        assertEquals(emptyList<OutboxEntry>(), outboxStore.load())
        engine.retry("cid-1")
        until { it.items.single().pending }
        // pending 표시와 전송·보관은 다른 스레드에서 이어진다: 둘 다 끝날 때까지 기다린다(상태가 바뀌는 사건이 따로 없다).
        while (c.sent.size < 2 || outboxStore.load().isEmpty()) yield()
        assertEquals(listOf(ClientMessages.send("cid-1", "한도"), ClientMessages.send("cid-1", "한도")), c.sent.toList())
        assertEquals(listOf(OutboxEntry("cid-1", "한도")), outboxStore.load())
    }

    @Test
    fun 돌아오면_살아_있는_듯한_죽은_연결을_버리고_놓친_것을_받는다() = wait {
        engine.start()
        val dead = transport.next()
        dead.hello(0)
        dead.say(created(1, "m1", "pickle", "하나"))
        until { it.lastEventId == 1L }
        // 끊겼다는 알림 없이 조용하다.
        engine.resume()
        val fresh = transport.next()
        assertTrue(dead.closed)
        assertEquals(1L, fresh.after)
        assertEquals(ConnectionState.Online, engine.state.value.connection) // 돌아올 때 「끊김」이 깜빡이지 않는다
        dead.say(created(9, "m9", "pickle", "늦은 말")) // 버린 연결의 늦은 글은 무시
        fresh.hello(2)
        fresh.say(created(2, "m2", "pickle", "결과"))
        until { it.items.size == 2 } // lastEventId 는 항목보다 먼저 바뀐다
        assertEquals(listOf<String?>("하나", "결과"), texts())
    }

    @Test
    fun 돌아오면_다시_붙기_대기를_기다리지_않는다() = wait {
        engine.start()
        val first = transport.next()
        first.hello(0)
        until { it.connection == ConnectionState.Online }
        hold = true // 대기가 끝나지 않는다
        first.drop()
        until { it.connection == ConnectionState.Offline }
        engine.resume()
        transport.next().hello(0)
        until { it.connection == ConnectionState.Online }
        Unit
    }

    @Test
    fun 목록을_못_받아_기다리던_중에도_돌아오면_바로_다시_받는다() = wait {
        history = "깨진 답"
        hold = true
        engine.start()
        until { it.connection == ConnectionState.Offline }
        history = """{"messages":[],"lastEventId":4}"""
        engine.resume()
        assertEquals(4L, transport.next().after)
    }

    private fun cardCreated(id: Long, state: String) =
        """{"id":$id,"type":"card.created","ts":"t","payload":{"cardId":"c1","messageId":"m9","bundleRef":"task-card@1","state":$state}}"""

    private fun cardPatch(id: Long, ops: String) =
        """{"id":$id,"type":"card.patch","ts":"t","payload":{"cardId":"c1","ops":$ops}}"""

    @Test
    fun 카드_패치는_상태에_적용되고_이전_번호는_버린다() = wait {
        engine.start()
        val c = transport.next()
        c.hello(0)
        c.say(cardCreated(5, """{"status":"queued","steps":[]}"""))
        c.say(cardPatch(6, """[{"op":"replace","path":"/status","value":"running"},{"op":"add","path":"/steps/-","value":{"label":"검색"}}]"""))
        c.say(cardPatch(4, """[{"op":"replace","path":"/status","value":"failed"}]"""))
        val s = until { it.cards["c1"]?.eventSeq == 6L }
        assertEquals("""{"status":"running","steps":[{"label":"검색"}]}""", s.cards["c1"]!!.state.toString())
    }

    @Test
    fun 다시_붙어_이력을_받아도_카드는_스냅샷_번호_이하_패치를_적용하지_않는다() = wait {
        history = """{"messages":[{"id":"m9","seq":3,"role":"pickle","kind":"card","body":{"cardId":"c1","bundleRef":"task-card@1","state":{"status":"running"},"eventSeq":6},"createdAt":"t"}],"lastEventId":6}"""
        engine.start()
        val c = transport.next()
        assertEquals("running", (engine.state.value.cards["c1"]!!.state as kotlinx.serialization.json.JsonObject)["status"].let { (it as JsonPrimitive).content })
        c.hello(6)
        c.say(cardPatch(6, """[{"op":"replace","path":"/status","value":"queued"}]"""))
        c.say(cardPatch(7, """[{"op":"replace","path":"/status","value":"succeeded"}]"""))
        val s = until { it.cards["c1"]?.eventSeq == 7L }
        assertEquals("succeeded", ((s.cards["c1"]!!.state as kotlinx.serialization.json.JsonObject)["status"] as JsonPrimitive).content)
    }

    private val permissionCard =
        """{"id":5,"type":"card.created","ts":"t","payload":{"cardId":"p1","messageId":"m9","bundleRef":"permission-card@1","state":{"requestId":"r1","status":"open"}}}"""

    private fun answered(id: Long) =
        """{"id":$id,"type":"card.patch","ts":"t","payload":{"cardId":"p1","ops":[{"op":"replace","path":"/status","value":"answered"}]}}"""

    private suspend fun cardOnline(): FakeTransport.Conn {
        engine.start()
        val c = transport.next()
        c.hello(0)
        c.say(permissionCard)
        until { it.cards.containsKey("p1") }
        return c
    }

    @Test
    fun 연결이_없을_때_누른_답은_보내지_못했다고_알리고_붙어도_보내지_않는다() = wait {
        val first = cardOnline()
        hold = true // 끊긴 상태를 붙잡는다. 곧바로 다시 붙으면 Offline 을 놓친다.
        first.drop()
        until { it.connection == ConnectionState.Offline }
        engine.answerPermission("r1", "o1")
        until { "r1" in it.answerFailed }
        assertTrue("버튼은 다시 열린다", engine.state.value.answering.isEmpty())
        gate.send(Unit)
        val c = transport.next()
        c.hello(5)
        until { it.connection == ConnectionState.Online }
        assertEquals(emptyList<String>(), c.sent.toList())
        assertEquals(setOf("r1"), engine.state.value.answerFailed)
        // 다시 눌러야 나간다.
        engine.answerPermission("r1", "o2")
        until { "r1" in it.answering }
        assertEquals(emptySet<String>(), engine.state.value.answerFailed)
        assertEquals(listOf(ClientMessages.answer("r1", "o2")), c.sent.toList())
    }

    @Test
    fun 보낸_뒤_끊기면_버튼을_열고_재생된_카드가_answered_면_거둔다() = wait {
        val first = cardOnline()
        engine.answerPermission("r1", "o1")
        engine.answerPermission("r1", "o2") // 요청당 한 번
        until { "r1" in it.answering }
        first.drop()
        until { "r1" in it.answerFailed && it.answering.isEmpty() }
        assertEquals(listOf(ClientMessages.answer("r1", "o1")), first.sent.toList())
        assertTrue("말풍선은 서버가 만든다", engine.state.value.items.none { it.role == "user" })
        val c = transport.next()
        c.hello(5)
        c.say(answered(6))
        until { it.answerFailed.isEmpty() }
        assertEquals(emptyList<String>(), c.sent.toList())
        assertEquals(emptyList<OutboxEntry>(), outboxStore.load())
    }

    @Test
    fun 보낸_답에_응답이_없으면_연결을_버리고_다시_붙는다() = wait {
        val first = cardOnline()
        engine.answerPermission("r1", "o1")
        until { "r1" in it.answering }
        answerTimeouts.send(Unit)
        until { "r1" in it.answerFailed && it.answering.isEmpty() }
        assertTrue(first.closed)
        val c = transport.next()
        c.hello(5)
        until { it.connection == ConnectionState.Online }
        assertEquals(emptyList<String>(), c.sent.toList())
    }

    private fun received() = """{"type":"permission.received","ts":"t","payload":{"requestId":"r1"}}"""

    private suspend fun tapAndReceive(optionId: String): FakeTransport.Conn {
        val c = cardOnline()
        engine.answerPermission("r1", optionId)
        until { it.pressed["r1"] == optionId && "r1" in it.answering }
        c.say(received())
        until { "r1" in it.answerReceived }
        return c
    }

    /** 서버가 늦는 차례 내내 붙드는 동안: 10초 시한이 지나도 실패가 아니고 연결도 그대로다. */
    private fun holdsThenConfirms(optionId: String) = wait {
        val c = tapAndReceive(optionId)
        assertEquals(emptyList<OutboxEntry>(), outboxStore.load())
        answerTimeouts.send(Unit)
        answerTimeouts.send(Unit)
        c.say(created(6, "m6", "pickle", "늦은 답"))
        val s = until { it.items.any { i -> i.text == "늦은 답" } }
        assertTrue(s.answerFailed.isEmpty())
        assertEquals(setOf("r1"), s.answering)
        assertFalse(c.closed)
        c.say(answered(7))
        val done = until { it.answering.isEmpty() }
        assertTrue(done.pressed.isEmpty() && done.answerReceived.isEmpty() && done.answerFailed.isEmpty())
    }

    @Test
    fun 늦는_차례의_승인은_받았다는_말_뒤로_확정까지_기다린다() = holdsThenConfirms("o1")

    @Test
    fun 늦는_차례의_거절은_받았다는_말_뒤로_확정까지_기다린다() = holdsThenConfirms("o2")

    @Test
    fun 받은_답은_끊겨도_실패가_아니다() = wait {
        val first = tapAndReceive("o1")
        hold = true // 끊긴 상태를 붙잡는다.
        first.drop()
        until { it.connection == ConnectionState.Offline }
        assertTrue(engine.state.value.answerFailed.isEmpty())
        assertEquals(setOf("r1"), engine.state.value.answering)
        gate.send(Unit)
        val c = transport.next()
        c.hello(5)
        c.say(answered(6))
        until { it.answering.isEmpty() }
    }

    @Test
    fun 받은_뒤_끝내_확정이_없으면_버튼을_열고_알린다() = wait {
        tapAndReceive("o1")
        confirmTimeouts.send(Unit)
        val s = until { "r1" in it.answerUnconfirmed }
        assertTrue(s.answering.isEmpty() && s.answerFailed.isEmpty())
        // 무엇을 눌렀는지는 남겨 「내 답」을 보인다.
        assertEquals("o1", s.pressed["r1"])
    }

    @Test
    fun 앱을_다시_켜도_확인_못_받은_답은_보내지_않고_알린다() = wait {
        outboxStore.save(listOf(OutboxEntry("perm:r1", "", "r1")))
        engine.start()
        val c = transport.next()
        c.hello(0)
        until { it.connection == ConnectionState.Online && "r1" in it.answerFailed }
        assertTrue(engine.state.value.answering.isEmpty())
        assertEquals(emptyList<String>(), c.sent.toList())
    }

    @Test
    fun rate_limited_는_막힘을_풀고_permission_closed_는_막은_채_카드를_기다린다() = wait {
        engine.start()
        val c = transport.next()
        c.hello(0)
        engine.answerPermission("r1", "o1")
        until { "r1" in it.answering }
        c.say("""{"type":"error","ts":"t","payload":{"code":"rate_limited","requestId":"r1"}}""")
        until { it.answering.isEmpty() && "r1" in it.answerFailed }
        engine.answerPermission("r1", "o1")
        until { "r1" in it.answering }
        c.say("""{"type":"error","ts":"t","payload":{"code":"permission_closed","requestId":"r1"}}""")
        c.say("""{"type":"status.changed","ts":"t","payload":{"text":"다음"}}""")
        until { it.status == "다음" }
        assertEquals(setOf("r1"), engine.state.value.answering)
        assertEquals(emptyList<OutboxEntry>(), outboxStore.load())
    }

    @Test
    fun 버튼으로_답한_말풍선_뒤에는_입력_중을_보이지_않는다() {
        fun mine(body: Map<String, kotlinx.serialization.json.JsonElement>) = ChatState(items = listOf(ChatItem("m:u1", "u1", null, "user", "text", JsonObject(body), 2)))
        val text = mapOf<String, kotlinx.serialization.json.JsonElement>("text" to JsonPrimitive("네"))
        assertFalse(mine(text + ("permission" to JsonObject(mapOf("requestId" to JsonPrimitive("r1"))))).awaitingReply)
        assertTrue(mine(text).awaitingReply)
    }

    @Test
    fun 카드_패치는_스냅샷_번호_이하면_버린다() {
        val t = CardTracker()
        val ops = JsonArray(listOf(JsonObject(mapOf("op" to JsonPrimitive("replace"), "path" to JsonPrimitive("/status"), "value" to JsonPrimitive("running")))))
        assertFalse("스냅샷 전 패치는 받을 곳이 없다", t.onPatch("c1", 5, ops))
        t.loadSnapshot("c1", JsonObject(emptyMap()), eventSeq = 10)
        assertFalse(t.onPatch("c1", 10, ops))
        assertFalse(t.onPatch("c1", 9, ops))
        assertTrue(t.onPatch("c1", 11, ops))
        assertEquals(11L, t.snapshot("c1")!!.eventSeq)
        assertFalse("같은 번호를 두 번 적용하지 않는다", t.onPatch("c1", 11, ops))
        t.loadSnapshot("c1", JsonObject(emptyMap()), eventSeq = 8) // 더 낡은 스냅샷은 무시
        assertEquals(11L, t.snapshot("c1")!!.eventSeq)
    }

    private fun message(seq: Int) = """{"id":"m$seq","seq":$seq,"role":"pickle","kind":"text","body":{"text":"말 $seq"},"createdAt":"t"}"""

    private fun page(messages: List<String>, last: Int = 120) = """{"messages":[${messages.joinToString(",")}],"lastEventId":$last}"""

    @Test
    fun 쉰_개가_넘는_대화는_이어_불러_첫_말까지_올라간다() = wait {
        history = page((71..120).map(::message))
        val asked = CopyOnWriteArrayList<Long>()
        olderPage = { before -> asked += before; MockResponse().setBody(page((maxOf(1, before.toInt() - 50) until before.toInt()).map(::message))) }
        engine.start()
        transport.next()
        assertEquals(OlderHistory.More, until { it.loaded && it.older != OlderHistory.Unknown }.older)
        engine.loadOlder()
        until { it.items.size == 100 && it.older == OlderHistory.More }
        engine.loadOlder()
        until { it.older == OlderHistory.Start }
        assertEquals((1..120).map { "말 $it" }, texts())
        engine.loadOlder()
        assertEquals(listOf(71L, 21L), asked.toList())
    }

    @Test
    fun 쉰_개가_안_되면_처음이고_더_묻지_않는다() = wait {
        history = page(listOf(message(1)), 1)
        engine.start()
        transport.next()
        assertEquals(OlderHistory.Start, until { it.older != OlderHistory.Unknown }.older)
    }

    @Test
    fun 앞_대화를_못_받으면_알리고_다시_부르면_받는다() = wait {
        history = page((71..120).map(::message))
        var fail = true
        olderPage = { if (fail) MockResponse().setResponseCode(500) else MockResponse().setBody(page(listOf(message(70)))) }
        engine.start()
        transport.next()
        until { it.older == OlderHistory.More }
        engine.loadOlder()
        until { it.older == OlderHistory.Failed }
        assertEquals(50, engine.state.value.items.size)
        fail = false
        engine.loadOlder()
        until { it.older == OlderHistory.Start }
        assertEquals("말 70", texts().first())
    }

    @Test
    fun 앞_대화의_카드는_받은_상태로_서고_받는_동안의_패치도_적용된다() = wait {
        history = page((71..120).map(::message))
        val asked = kotlinx.coroutines.channels.Channel<Unit>(1)
        val release = java.util.concurrent.CountDownLatch(1)
        fun card(seq: Int, cardId: String, status: String) =
            """{"id":"m$seq","seq":$seq,"role":"pickle","kind":"card","body":{"cardId":"$cardId","bundleRef":"permission-card@1","state":{"requestId":"$cardId","status":"$status"},"eventSeq":$seq},"createdAt":"t"}"""
        olderPage = {
            asked.trySend(Unit)
            release.await(5, java.util.concurrent.TimeUnit.SECONDS)
            MockResponse().setBody(page(listOf(card(60, "done", "answered"), card(61, "late", "open"))))
        }
        engine.start()
        val c = transport.next()
        c.hello(120)
        until { it.older == OlderHistory.More }
        engine.loadOlder()
        asked.receive()
        c.say("""{"id":121,"type":"card.patch","ts":"t","payload":{"cardId":"late","ops":[{"op":"replace","path":"/status","value":"answered"}]}}""")
        c.say(created(122, "m122", "pickle", "뒤에 온 말"))
        until { it.items.last().text == "뒤에 온 말" }
        release.countDown()
        val s = until { it.older == OlderHistory.Start }
        fun status(id: String) = ((s.cards[id]!!.state as JsonObject)["status"] as JsonPrimitive).content
        assertEquals("answered", status("done"))
        assertEquals("answered", status("late"))
    }

    private val photo = MessageAttachment("art-1", "영수증.jpg", "image/jpeg", 1200)

    @Test
    fun 첨부만_든_말은_다시_켠_뒤에도_같은_첨부로_보낸다() = wait {
        hold = true
        outboxStore.save(listOf(OutboxEntry("cid-old", "", attachments = listOf(photo))))
        engine.start()
        val c = transport.next()
        c.hello(0)
        until { it.connection == ConnectionState.Online }
        assertEquals(listOf("""{"type":"message.send","payload":{"clientId":"cid-old","text":"","attachments":["art-1"]}}"""), c.sent.toList())
        assertEquals(listOf(photo), engine.state.value.items.single().attachments)
    }

    @Test
    fun 서버가_서버_브라우저를_알리면_보내는_말에_싣는다() = wait {
        features = """{"mcpServerBrowser":true}"""
        engine.start()
        val c = transport.next()
        c.hello(0)
        until { it.serverBrowser }
        engine.send("위키 연결해 줘")
        until { it.items.size == 1 }
        assertEquals(listOf("""{"type":"message.send","payload":{"clientId":"cid-1","text":"위키 연결해 줘","browser":"server"}}"""), c.sent.filter { "message.send" in it })
    }

    @Test
    fun 사라진_첨부는_다시_보내지_않고_표시하며_지운_첨부는_말풍선에_남긴다() = wait {
        engine.start()
        val c = transport.next()
        c.hello(0)
        until { it.connection == ConnectionState.Online }
        engine.send("이거", listOf(photo))
        until { it.items.size == 1 }
        c.say("""{"type":"error","ts":"t","payload":{"code":"attachment_missing","clientId":"cid-1"}}""")
        val failed = until { it.items.single().failed }.items.single()
        assertTrue(failed.attachmentsMissing)
        assertEquals(emptyList<OutboxEntry>(), outboxStore.load())
        c.say("""{"id":1,"type":"artifact.deleted","ts":"t","payload":{"artifactId":"art-1"}}""")
        until { it.items.single().attachments.single().deleted }
        Unit
    }

    @Test
    fun 지운_파일의_카드_말풍선도_지운_것으로_바뀐다() = wait {
        history = """{"messages":[{"id":"m1","seq":7,"role":"pickle","kind":"file","body":{"artifactId":"art-9","name":"정리.md"},"createdAt":"t"}],"lastEventId":7}"""
        engine.start()
        val c = transport.next()
        c.hello(7)
        c.say("""{"id":8,"type":"artifact.deleted","ts":"t","payload":{"artifactId":"art-9"}}""")
        until { it.items.single().body["deleted"]?.toString() == "true" }
        Unit
    }

    @Test
    fun 옛_구간은_따로_두고_양쪽으로_넘기며_보내면_최신으로_돌아온다() = wait {
        history = page((71..120).map(::message))
        fun window(range: IntRange, older: Boolean, newer: Boolean) = MockResponse().setBody(
            """{"messages":[${range.joinToString(",") { message(it) }}],"hasOlder":$older,"hasNewer":$newer,"openCards":[],"lastEventId":3}""",
        )
        windowPage = { name, seq ->
            when {
                name == "around" && seq == 10L -> window(5..15, older = true, newer = true)
                name == "after" -> window(16..20, older = true, newer = false)
                else -> MockResponse().setResponseCode(404)
            }
        }
        olderPage = { MockResponse().setBody(page((1..4).map(::message))) }
        engine.start()
        val c = transport.next()
        c.hello(120)
        until { it.loaded }

        engine.openWindow(10)
        until { it.window?.loading == false }
        engine.loadWindowOlder()
        until { it.window?.hasOlder == false && it.window?.loading == false }
        engine.loadWindowNewer()
        until { it.window?.hasNewer == false && it.window?.loading == false }
        c.say(created(121, "m121", "pickle", "새 말"))
        val s = until { it.items.last().text == "새 말" }
        assertEquals((1..20).map { "말 $it" }, s.window!!.items.map { it.text })
        assertEquals(120L, s.window!!.latest)
        assertEquals(121L, s.lastEventId)

        engine.send("안녕")
        assertEquals("안녕", until { it.window == null && it.items.last().text == "안녕" }.items.last().text)

        engine.openWindow(999)
        assertEquals(WindowFailure.Gone, until { it.window?.failure != null }.window!!.failure)
        assertEquals("안녕", texts().last())
        engine.closeWindow()
        until { it.window == null }
        Unit
    }
}

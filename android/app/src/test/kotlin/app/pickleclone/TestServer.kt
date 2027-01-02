package app.pickleclone

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import app.pickleclone.protocol.ChatEngine
import app.pickleclone.protocol.ChatTransport
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.SessionManager

/** 경로별로 미리 정한 답을 주는 가짜 서버. 받은 요청을 `requests` 에 쌓는다. */
class FakeServer {
    val server = MockWebServer()
    val requests = java.util.concurrent.CopyOnWriteArrayList<RecordedRequest>()
    private val routes = java.util.concurrent.ConcurrentHashMap<String, MockResponse>()

    init {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests += request
                if (request.method == "GET" && request.path!!.startsWith("/v1/messages")) return MockResponse().setHeader("content-type", "application/json").setBody(history)
                handler?.invoke(request)?.let { return it }
                return routes["${request.method} ${request.path}"] ?: MockResponse().setResponseCode(404).setBody("""{"error":{"code":"not_found"}}""")
            }
        }
        server.start()
    }

    /** 요청 본문에 따라 답이 달라지는 가짜(금고 노드 등). null 이면 [on] 의 답. */
    @Volatile var handler: ((RecordedRequest) -> MockResponse?)? = null

    /** `GET /v1/messages` 의 답. */
    @Volatile var history = """{"messages":[],"lastEventId":0}"""

    val baseUrl: String get() = server.url("/").toString().trimEnd('/')

    fun on(method: String, path: String, body: String, status: Int = 200) {
        routes["$method $path"] = MockResponse().setResponseCode(status).setHeader("content-type", "application/json").setBody(body)
    }

    /** 그 경로는 연결을 끊어 네트워크 오류로 만든다. */
    fun drop(method: String, path: String) {
        routes["$method $path"] = MockResponse().setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.DISCONNECT_AT_START)
    }

    fun count(path: String) = requests.count { it.path == path }

    /** 닫았는가. 닫힌 서버를 향한 재시도는 [Harness] 가 멈춘다. */
    @Volatile var down = false

    fun shutdown() {
        down = true
        server.shutdown()
    }
}

/** 가짜 소켓. 엔진이 붙을 때마다 한 줄이 생기고 시험이 서버 쪽에서 말을 건다. */
class TestTransport : ChatTransport {
    class Conn(val listener: ChatTransport.Listener) : ChatTransport.Connection {
        val sent = java.util.concurrent.CopyOnWriteArrayList<String>()

        override fun send(text: String): Boolean = sent.add(text)

        override fun close(code: Int, reason: String) = Unit

        fun say(json: String) = listener.onText(json)

        fun hello(last: Long = 0, status: String? = null) =
            say("""{"type":"hello","ts":"t","payload":{"lastEventId":$last,"serverTime":"t","status":${status?.let { "\"$it\"" } ?: "null"}}}""")

        fun pickleReady(id: Long) = say("""{"id":$id,"type":"pickle.ready","ts":"t","payload":{"readyAt":"t"}}""")
    }

    private val waiters = java.util.concurrent.LinkedBlockingQueue<Conn>()

    override fun connect(after: Long?, accessToken: String, listener: ChatTransport.Listener): ChatTransport.Connection =
        Conn(listener).also { waiters.put(it) }

    /** 다음 연결이 생길 때까지(사건) 기다린다. */
    fun next(): Conn = waiters.poll(5, java.util.concurrent.TimeUnit.SECONDS) ?: error("연결이 안 생겼다")
}

class Harness(val fake: FakeServer, scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)) {
    val store = InMemorySessionStore()
    val api = PickleApi(fake.baseUrl)
    /** 계정이 지워져 키를 지운 사용자들. */
    val wiped = java.util.concurrent.CopyOnWriteArrayList<String>()
    val sessions = SessionManager(api, store) { wiped += it }
    val transport = TestTransport()
    // 기다림 없이 다시 시도한다. 서버를 닫은 뒤에는 멈춘다: 끝난 시험의 엔진이 남은 시험 내내 CPU 를 먹는다.
    val chat = ChatEngine(api, sessions, transport, scope, backoff = { if (fake.down) kotlinx.coroutines.awaitCancellation() })
    val controller = AppController(
        api = api,
        sessions = sessions,
        store = store,
        install = InstallInfo(store.deviceId(), "Pixel", "0.1.1", "1"),
        serverBaseUrl = fake.baseUrl,
        scope = scope,
        newVerifier = { "fixed-verifier" },
        chat = chat,
        now = { clock },
        pause = { paused += it; clock += it },
    )

    /** 컨트롤러가 보는 시각(ms). 시험이 당긴다. */
    @Volatile var clock = 0L

    /** 세팅 화면에서 더 기다린 시간들. */
    val paused = java.util.concurrent.CopyOnWriteArrayList<Long>()
}

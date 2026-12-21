package kr.co.sandcorp.pickle

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import kr.co.sandcorp.pickle.protocol.InMemorySessionStore
import kr.co.sandcorp.pickle.protocol.PickleApi
import kr.co.sandcorp.pickle.protocol.SessionManager

/** 경로별로 미리 정한 답을 주는 가짜 서버. 받은 요청을 `requests` 에 쌓는다. */
class FakeServer {
    val server = MockWebServer()
    val requests = java.util.concurrent.CopyOnWriteArrayList<RecordedRequest>()
    private val routes = java.util.concurrent.ConcurrentHashMap<String, MockResponse>()

    init {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests += request
                return routes["${request.method} ${request.path}"] ?: MockResponse().setResponseCode(404).setBody("""{"error":{"code":"not_found"}}""")
            }
        }
        server.start()
    }

    val baseUrl: String get() = server.url("/").toString().trimEnd('/')

    fun on(method: String, path: String, body: String, status: Int = 200) {
        routes["$method $path"] = MockResponse().setResponseCode(status).setHeader("content-type", "application/json").setBody(body)
    }

    fun count(path: String) = requests.count { it.path == path }

    fun shutdown() = server.shutdown()
}

class Harness(val fake: FakeServer, scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)) {
    val store = InMemorySessionStore()
    val api = PickleApi(fake.baseUrl)
    val sessions = SessionManager(api, store)
    val controller = AppController(
        api = api,
        sessions = sessions,
        store = store,
        install = InstallInfo(store.deviceId(), "Pixel", "0.1.1"),
        serverBaseUrl = fake.baseUrl,
        scope = scope,
        newVerifier = { "fixed-verifier" },
        settingPollMillis = 20,
    )
}

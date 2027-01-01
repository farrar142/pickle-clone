package app.pickleclone.protocol

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.util.concurrent.LinkedBlockingQueue

class AttachmentTrayTest {
    private lateinit var server: MockWebServer
    private lateinit var scope: CoroutineScope
    private lateinit var tray: AttachmentTray
    private val requests = LinkedBlockingQueue<Pair<String, String>>()
    @Volatile private var upload: () -> MockResponse = { ok() }
    private var ids = 0

    private fun ok() = MockResponse().setBody("""{"id":"art-1","name":"a.txt","mime":"text/plain","size":5,"createdAt":"t"}""")

    @Before
    fun setUp() {
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests.put("${request.method} ${request.path}" to request.body.readUtf8())
                return when (request.method) {
                    "GET" -> MockResponse().setBody("{\"maxBytes\":100,\"video\":{\"maxBytes\":10,\"longEdge\":1280,\"bitrate\":3000000,\"fps\":30,\"maxSeconds\":180}}")
                    "POST" -> upload()
                    else -> MockResponse().setResponseCode(204)
                }
            }
        }
        server.start()
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val store = InMemorySessionStore().also { it.save(StoredSession("a1", "r1", "u1")) }
        val api = PickleApi(server.url("/").toString().trimEnd('/'))
        val sessions = SessionManager(api, store)
        tray = AttachmentTray(api, sessions, scope, AttachmentLibrary(api, sessions), newClientId = { "cid-${++ids}" })
    }

    @After
    fun tearDown() {
        scope.cancel()
        server.shutdown()
    }

    private fun wait(block: suspend () -> Unit): Unit = runBlocking { withTimeout(5000) { block() } }

    private fun file(): File = File.createTempFile("attach", ".txt").apply { writeText("hello"); deleteOnExit() }

    private fun source(f: File, size: Long = 5) = PickSource("a.txt", "text/plain") { PickedFile(f.path, "a.txt", "text/plain", size) }

    private suspend fun until(pred: (TrayState) -> Boolean) = tray.state.first(pred)

    private fun request() = requests.poll(5, java.util.concurrent.TimeUnit.SECONDS)!!

    @Test
    fun 실패하면_보내지_못하고_다시_누르면_같은_clientId_로_올린다() = wait {
        upload = { MockResponse().setResponseCode(503).setBody("""{"error":{"code":"storage_unavailable","message":"x"}}""") }
        val f = file()
        tray.add(listOf(source(f)))
        assertFalse(tray.state.value.canSend)
        until { it.items.single().phase == UploadPhase.Failed }
        assertEquals(emptyList<MessageAttachment>(), tray.take())
        val first = request()
        assertEquals("POST /v1/attachments?clientId=cid-1&name=a.txt" to "hello", first)
        upload = { ok() }
        tray.retry("cid-1")
        until { it.canSend }
        assertEquals(first, request())
        assertEquals(listOf(MessageAttachment("art-1", "a.txt", "text/plain", 5)), tray.take())
        assertTrue(tray.state.value.items.isEmpty())
        assertFalse(f.exists())
    }

    @Test
    fun 올리는_중에_빼면_취소하고_다_올린_것을_빼면_서버에서_지운다() = wait {
        upload = { MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE) }
        tray.add(listOf(source(file())))
        request()
        tray.remove("cid-1")
        assertTrue(tray.state.value.items.isEmpty() && tray.state.value.canSend)
        upload = { ok() }
        tray.add(listOf(source(file())))
        until { it.items.singleOrNull()?.phase == UploadPhase.Done }
        request()
        tray.remove("cid-2")
        assertEquals("DELETE /v1/artifacts/art-1", request().first)
    }

    @Test
    fun 개수와_크기_한도를_넘거나_동영상이면_붙이지_않는다() = wait {
        tray.add(listOf(source(file(), size = 101L * 1024 * 1024)))
        until { it.notice == AttachmentNotice.TooBig && it.items.isEmpty() }
        tray.add(listOf(PickSource("v.mp4", "video/mp4") { null }))
        assertEquals(AttachmentNotice.Video, tray.state.value.notice)
        upload = { MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE) }
        tray.add(List(21) { source(file()) })
        assertEquals(20, tray.state.value.items.size)
        assertEquals(AttachmentNotice.TooMany, tray.state.value.notice)
    }

    @Test
    fun 앱을_막_켜며_받은_동영상은_정책을_받은_뒤에_붙인다() = wait {
        upload = { MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE) }
        tray.addShared(listOf(PickSource("v.mp4", "video/mp4", video = { null }) { null }))
        until { it.notice == AttachmentNotice.Unreadable }
        assertEquals("GET /v1/attachments/policy", request().first)
    }

    @Test
    fun 동영상은_정책대로_줄인_것을_올리고_길거나_줄여도_크면_붙이지_않는다() = wait {
        tray.refreshPolicy()
        until { it.policy.video != null }
        request()
        val f = file()
        fun video(shrink: () -> PickedFile) = PickSource("v.mov", "video/quicktime", video = { shrink() }) { error("원본은 올리지 않는다") }
        tray.add(listOf(video { PickedFile(f.path, "v.mp4", "video/mp4", 5) }))
        until { it.items.singleOrNull()?.phase == UploadPhase.Done }
        assertEquals("POST /v1/attachments?clientId=cid-1&name=v.mp4", request().first)
        tray.add(listOf(video { throw VideoTooLongException() }))
        until { it.notice == AttachmentNotice.VideoTooLong && it.items.size == 1 }
        tray.add(listOf(video { PickedFile(file().path, "v.mp4", "video/mp4", 11) }))
        until { it.notice == AttachmentNotice.VideoTooLong && it.items.size == 1 }
        assertTrue(requests.isEmpty())
    }
}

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
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList

class ArchiveEngineTest {
    private lateinit var server: MockWebServer
    private lateinit var scope: CoroutineScope
    private lateinit var engine: ArchiveEngine
    private val paths = CopyOnWriteArrayList<String>()

    private fun art(id: String, at: String, name: String = "$id.md") = """{"id":"$id","name":"$name","mime":"text/markdown","size":1200,"createdAt":"$at"}"""

    private var page1 = """{"items":[${art("a3", "2026-12-03T00:00:00Z")},${art("a2", "2026-12-02T00:00:00Z")}],"next":"c1"}"""
    private var page2 = """{"items":[${art("a1", "2026-12-01T00:00:00Z")}],"next":null}"""
    private var renderStatus = 200

    @Before
    fun setUp() {
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                paths += request.path!!
                val p = request.path!!
                return when {
                    request.getHeader("Authorization") != "Bearer a1" -> MockResponse().setResponseCode(401)
                    p == "/v1/artifacts" -> MockResponse().setBody(page1)
                    p == "/v1/artifacts?cursor=c1" -> MockResponse().setBody(page2)
                    p == "/v1/artifacts/a2/render" -> if (renderStatus == 200) MockResponse().setBody("<h1>둘</h1>") else MockResponse().setResponseCode(renderStatus).setBody("""{"error":{"code":"not_found","message":"x"}}""")
                    p == "/v1/artifacts/a2/download" -> MockResponse().setBody("# 원본")
                    p == "/v1/artifacts/zz" -> MockResponse().setBody(art("zz", "2026-12-09T00:00:00Z", "채팅에서.md"))
                    p == "/v1/artifacts/zz/render" -> MockResponse().setBody("<p>zz</p>")
                    else -> MockResponse().setResponseCode(404).setBody("""{"error":{"code":"not_found","message":"x"}}""")
                }
            }
        }
        server.start()
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val store = InMemorySessionStore().also { it.save(StoredSession("a1", "r1", "u1")) }
        val api = PickleApi(server.url("/").toString().trimEnd('/'))
        engine = ArchiveEngine(api, SessionManager(api, store), scope)
    }

    @After
    fun tearDown() {
        scope.cancel()
        server.shutdown()
    }

    private fun wait(block: suspend () -> Unit): Unit = runBlocking { withTimeout(5000) { block() } }

    @Test
    fun 새로고침하면_최신_순_목록과_다음_커서를_받는다() = wait {
        assertFalse(engine.state.value.loaded)
        engine.refresh()
        val s = engine.state.first { it.loaded }
        assertEquals(listOf("a3", "a2"), s.items.map { it.id })
        assertEquals("c1", s.next)
        assertEquals(1200L, s.items[0].size)
    }

    @Test
    fun 오프라인으로_처음_열어도_마지막으로_받은_목록을_보인다() = wait {
        val store = InMemorySessionStore().also { it.save(StoredSession("a1", "r1", "u1")) }
        val api = PickleApi(server.url("/").toString().trimEnd('/'))
        val first = ArchiveEngine(api, SessionManager(api, store), scope, StoreArchiveCache(store))
        first.refresh()
        first.state.first { it.loaded }
        server.shutdown()
        val cold = ArchiveEngine(api, SessionManager(api, store), scope, StoreArchiveCache(store))
        cold.refresh()
        val s = cold.state.first { it.loaded }
        assertEquals(listOf("a3", "a2"), s.items.map { it.id })
        assertTrue(s.error)
        store.setArchiveCache(null)
        val empty = ArchiveEngine(api, SessionManager(api, store), scope, StoreArchiveCache(store))
        empty.refresh()
        assertTrue(empty.state.first { it.error }.let { !it.loaded && it.items.isEmpty() })
    }

    @Test
    fun 목록을_읽기_전에_지워진_소식도_저장해_둔_목록에서_뺀다() {
        val store = InMemorySessionStore()
        val cache = StoreArchiveCache(store)
        cache.save(listOf(Artifact("a1", name = "a1.md"), Artifact("a2", name = "a2.md")))
        ArchiveEngine(PickleApi("http://unused.invalid"), SessionManager(PickleApi("http://unused.invalid"), store), scope, cache).onDeleted("a1")
        assertEquals(listOf("a2"), cache.load().map { it.id })
    }

    @Test
    fun 더_보기는_커서로_다음_쪽을_이어_붙이고_끝에서는_멈춘다() = wait {
        engine.refresh()
        engine.state.first { it.loaded }
        engine.loadMore()
        val s = engine.state.first { it.items.size == 3 }
        assertEquals(listOf("a3", "a2", "a1"), s.items.map { it.id })
        assertNull(s.next)
        val before = paths.size
        engine.loadMore()
        kotlinx.coroutines.delay(50)
        assertEquals(before, paths.size) // 끝이라 요청이 없다
    }

    @Test
    fun artifact_created_는_맨_위에_붙고_같은_id_는_다시_붙지_않는다() = wait {
        engine.refresh()
        engine.state.first { it.loaded }
        val fresh = Artifact("a9", name = "새것.md", createdAt = "2026-12-09T00:00:00Z")
        engine.onCreated(fresh)
        engine.onCreated(fresh)
        assertEquals(listOf("a9", "a3", "a2"), engine.state.value.items.map { it.id })
    }

    @Test
    fun 새로고침해도_그_사이_이벤트로_붙은_더_새_것은_남는다() = wait {
        engine.refresh()
        engine.state.first { it.loaded }
        engine.onCreated(Artifact("a9", name = "새것.md", createdAt = "2026-12-09T00:00:00Z"))
        engine.refresh()
        kotlinx.coroutines.delay(100)
        assertEquals(listOf("a9", "a3", "a2"), engine.state.first { !it.loading }.items.map { it.id })
    }

    @Test
    fun 시트를_열면_렌더된_문서가_온다() = wait {
        engine.refresh()
        engine.state.first { it.loaded }
        engine.open("a2")
        val v = engine.viewer.first { it is ViewerState.Ready } as ViewerState.Ready
        assertEquals("<h1>둘</h1>", v.html)
        assertEquals("a2.md", v.artifact.name)
    }

    @Test
    fun 목록에_없는_문서도_메타를_받아_연다() = wait {
        engine.open("zz")
        val v = engine.viewer.first { it is ViewerState.Ready } as ViewerState.Ready
        assertEquals("채팅에서.md", v.artifact.name)
    }

    @Test
    fun 없는_문서는_실패_상태_닫으면_늦은_답은_버린다() = wait {
        engine.open("nope")
        assertTrue((engine.viewer.first { it is ViewerState.Failed } as ViewerState.Failed).notFound)
        engine.open("a2")
        engine.closeViewer()
        kotlinx.coroutines.delay(100)
        assertNull(engine.viewer.value)
    }

    @Test
    fun 다운로드는_원본_바이트() = wait {
        assertEquals("# 원본", engine.download("a2")!!.decodeToString())
        assertNull(engine.download("nope"))
    }

    @Test
    fun clear_는_모두_비운다() = wait {
        engine.refresh()
        engine.state.first { it.loaded }
        engine.clear()
        assertEquals(ArchiveState(), engine.state.value)
    }

    @Test
    fun 한_작업의_문서는_쓴_순서로_서고_묶음끼리는_최신_순이다() {
        fun a(id: String, task: String?) = Artifact(id = id, taskId = task, name = "$id.md")
        val newestFirst = listOf(a("3", "t2"), a("2", "t2"), a("1", "t2"), a("x", null), a("y", null), a("b", "t1"), a("a", "t1"))
        assertEquals(listOf("1", "2", "3", "x", "y", "a", "b"), seriesInWriteOrder(newestFirst).map { it.id })
        assertEquals(emptyList<Artifact>(), seriesInWriteOrder(emptyList()))
    }
}

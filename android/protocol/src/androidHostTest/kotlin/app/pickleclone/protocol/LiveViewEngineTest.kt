package app.pickleclone.protocol

import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class LiveViewEngineTest {
    /** 정한 답을 차례로 준다. 다 쓰면 마지막 답을 되풀이한다. */
    private class FakeApi(vararg answers: ApiResult<LiveViewResponse>) : LiveViewApi {
        val queue = ArrayDeque(answers.toList())
        var prepares = 0
        var views = 0

        override suspend fun prepare(): ApiResult<Unit> {
            prepares++
            return ApiResult.Ok(Unit)
        }

        override suspend fun view(): ApiResult<LiveViewResponse> {
            views++
            return if (queue.size > 1) queue.removeFirst() else queue.first()
        }
    }

    private fun answer(status: String, url: String? = null) = ApiResult.Ok(LiveViewResponse(status, null, url))

    private val ready = answer("ready", "https://live.example.test/s/#t")

    private fun TestScope.engine(api: LiveViewApi) =
        LiveViewEngine(api, backgroundScope, allowed = { it.startsWith("https://live.example.test/") }, now = { testScheduler.currentTime })

    /** 열고 페이지가 `ready` 를 알린 상태까지. */
    private fun TestScope.live(api: FakeApi): LiveViewEngine = engine(api).also {
        it.start()
        runCurrent()
        it.pageState(it.state.value.page!!.generation, "ready")
    }

    private fun TestScope.pass(ms: Long) {
        advanceTimeBy(ms)
        runCurrent()
    }

    @Test
    fun 준비되면_주소를_열고_페이지의_ready_로_붙는다() = runTest {
        val api = FakeApi(answer("preparing"), answer("preparing"), ready)
        val engine = engine(api)
        engine.start()
        runCurrent()
        assertEquals(LivePhase.Opening, engine.state.value.phase)
        pass(LiveViewEngine.FIRST_POLL_MS)
        pass(LiveViewEngine.POLL_MS)

        val page = engine.state.value.page!!
        assertEquals(LivePageLoad("https://live.example.test/s/#t", 1), page)
        engine.pageState(page.generation, "ready")
        assertEquals(LivePhase.Live, engine.state.value.phase)
        assertEquals(1, api.prepares)
    }

    @Test
    fun 끝난_요청과_닫힌_브라우저에서는_그만둔다() = runTest {
        for ((status, phase) in listOf("not_pending" to LivePhase.NotPending, "browser_gone" to LivePhase.BrowserGone, "error" to LivePhase.Failed)) {
            val api = FakeApi(answer(status))
            val engine = engine(api)
            engine.start()
            pass(60_000)
            assertEquals(phase, engine.state.value.phase)
            assertEquals(1, api.views)
        }
    }

    @Test
    fun 빌드한_출처가_아닌_주소는_열지_않는다() = runTest {
        val engine = engine(FakeApi(answer("ready", "https://evil.example.test/s/#t")))
        engine.start()
        runCurrent()
        assertNull(engine.state.value.page)
        assertEquals(LivePhase.Failed, engine.state.value.phase)
    }

    @Test
    fun 다시_누르면_처음부터_연다() = runTest {
        val engine = engine(FakeApi(answer("error"), ready))
        engine.start()
        runCurrent()
        engine.retry()
        runCurrent()
        assertEquals(1, engine.state.value.page!!.generation)
    }

    @Test
    fun 멈추면_연결하는_중_이고_10초면_새_주소로_다시_연다() = runTest {
        val api = FakeApi(ready)
        val engine = live(api)
        engine.pageState(1, "stalled")
        assertEquals(LivePhase.Connecting, engine.state.value.phase)
        pass(LiveViewEngine.STALL_REOPEN_MS - 1)
        assertEquals(1, engine.state.value.page!!.generation)
        pass(1)
        assertEquals(2, engine.state.value.page!!.generation)
        assertEquals(LivePhase.Connecting, engine.state.value.phase)
    }

    @Test
    fun 멈춤이_풀리면_다시_열지_않는다() = runTest {
        val engine = live(FakeApi(ready))
        engine.pageState(1, "stalled")
        engine.pageState(1, "ready")
        pass(60_000)
        assertEquals(1, engine.state.value.page!!.generation)
        assertEquals(LivePhase.Live, engine.state.value.phase)
    }

    @Test
    fun ready_가_안_오면_2_4_8초_간격으로_다시_열고_그만둔다() = runTest {
        val engine = engine(FakeApi(ready))
        engine.start()
        runCurrent()
        val load = LiveViewEngine.LOAD_TIMEOUT_MS
        var generation = 1
        for (wait in listOf(2_000L, 4_000L, 8_000L)) {
            pass(load)
            assertNull(engine.state.value.page)
            pass(wait - 1)
            assertNull(engine.state.value.page)
            pass(1)
            assertEquals(++generation, engine.state.value.page!!.generation)
        }
        pass(load)
        assertEquals(LivePhase.Failed, engine.state.value.phase)
        assertNull(engine.state.value.page)
    }

    @Test
    fun 페이지를_계속_못_받으면_열지_못했다고_하고_다시_누르면_처음부터다() = runTest {
        val api = FakeApi(ready)
        val engine = engine(api)
        engine.start()
        runCurrent()
        for (wait in listOf(2_000L, 4_000L, 8_000L)) {
            engine.pageLost(engine.state.value.page!!.generation)
            pass(wait)
        }
        engine.pageLost(engine.state.value.page!!.generation)
        assertEquals(LivePhase.Failed, engine.state.value.phase)
        pass(60_000)
        assertEquals(4, api.views)

        engine.retry()
        runCurrent()
        assertEquals(LivePhase.Opening, engine.state.value.phase)
        engine.pageLost(5)
        pass(2_000)
        assertEquals(6, engine.state.value.page!!.generation)
    }

    @Test
    fun 붙었다가_끊기면_끊긴_때를_두고_바로_한_번_그_뒤_2_4_8초_간격으로_계속_연다() = runTest {
        val engine = live(FakeApi(ready))
        pass(5_000)
        engine.pageLost(1)
        runCurrent()
        for (wait in listOf(2_000L, 4_000L, 8_000L, 8_000L, 8_000L)) {
            engine.pageLost(engine.state.value.page!!.generation)
            assertEquals(LivePhase.Connecting, engine.state.value.phase)
            pass(wait)
        }
        assertEquals(5_000L, engine.state.value.stalledSinceMs)
        engine.pageState(engine.state.value.page!!.generation, "ready")
        assertNull(engine.state.value.stalledSinceMs)
    }

    @Test
    fun 주소를_계속_못_받으면_열지_못했다고_한다() = runTest {
        for (failure in listOf(ApiResult.NetworkError(java.io.IOException()), ApiResult.Failure(503, null))) {
            val api = FakeApi(failure)
            val engine = engine(api)
            engine.start()
            pass(2_000 + 4_000 + 8_000)
            assertEquals(LivePhase.Failed, engine.state.value.phase)
            assertEquals(4, api.views)
        }
    }

    @Test
    fun 떠난_동안_페이지를_잃으면_다시_열지_않고_돌아오면_연다() = runTest {
        val api = FakeApi(ready)
        val engine = live(api)
        engine.leave()
        engine.pageLost(1)
        pass(10 * 60_000)
        assertEquals(1, api.views)
        assertEquals(LivePhase.Connecting, engine.state.value.phase)

        engine.resume()
        runCurrent()
        assertEquals(2, engine.state.value.page!!.generation)
    }

    @Test
    fun 끊긴_동안_마지막_화면을_두고_새_주소가_오면_바꾼다() = runTest {
        val engine = live(FakeApi(ready, answer("preparing"), ready))
        engine.pageState(1, "closed")
        runCurrent()
        assertEquals(1, engine.state.value.page!!.generation)
        assertEquals(LivePhase.Connecting, engine.state.value.phase)
        pass(LiveViewEngine.FIRST_POLL_MS)
        assertEquals(2, engine.state.value.page!!.generation)
    }

    @Test
    fun 새_주소를_받기_전에_영상이_돌아오면_그대로_쓴다() = runTest {
        val api = FakeApi(ready, answer("preparing"))
        val engine = live(api)
        engine.pageState(1, "stalled")
        pass(LiveViewEngine.STALL_REOPEN_MS)
        engine.pageState(1, "ready")
        pass(60_000)
        assertEquals(LivePhase.Live, engine.state.value.phase)
        assertEquals(1, engine.state.value.page!!.generation)
        assertEquals(2, api.views)
    }

    @Test
    fun 다른_기기가_열면_다시_붙지_않는다() = runTest {
        val api = FakeApi(ready)
        val engine = live(api)
        engine.pageState(1, "replaced")
        pass(60_000)
        assertEquals(LivePhase.Replaced, engine.state.value.phase)
        assertNull(engine.state.value.page)
        assertEquals(1, api.views)
    }

    @Test
    fun 끊긴_뒤_요청이_끝났으면_그렇게_말한다() = runTest {
        val engine = live(FakeApi(ready, answer("not_pending")))
        engine.pageState(1, "closed")
        runCurrent()
        assertEquals(LivePhase.NotPending, engine.state.value.phase)
    }

    @Test
    fun 앞_페이지의_말은_버린다() = runTest {
        val engine = live(FakeApi(ready))
        engine.pageState(1, "closed")
        runCurrent()
        engine.pageState(1, "replaced")
        engine.deadline(1, 10, false)
        assertEquals(LivePhase.Connecting, engine.state.value.phase)
        assertNull(engine.state.value.countdown)
    }

    @Test
    fun 남은_시간은_받은_때부터_단조_시계로_센다() = runTest {
        val engine = live(FakeApi(ready))
        pass(5_000)
        engine.deadline(1, 250, true)
        assertEquals(LiveCountdown(255_000, true), engine.state.value.countdown)
        engine.host(1, "shop.example")
        assertEquals("shop.example", engine.state.value.host)
    }

    @Test
    fun 떠난_지_60초면_끊고_돌아오면_새로_연다() = runTest {
        val api = FakeApi(ready)
        val engine = live(api)
        engine.leave()
        pass(LiveViewEngine.LEAVE_MS - 1)
        engine.resume()
        pass(60_000)
        assertEquals(1, engine.state.value.page!!.generation)

        engine.leave()
        pass(LiveViewEngine.LEAVE_MS)
        assertNull(engine.state.value.page)
        engine.resume()
        runCurrent()
        assertEquals(2, engine.state.value.page!!.generation)
        assertEquals(LivePhase.Connecting, engine.state.value.phase)
    }

    @Test
    fun 같은_주소는_WebView_하나만_연다() = runTest {
        val engine = live(FakeApi(ready))
        assertEquals(true, engine.claim(1))
        assertEquals(false, engine.claim(1))
    }

    @Test
    fun 네트워크_오류_뒤에는_연결부터_다시_시킨다() = runTest {
        val api = FakeApi(ApiResult.NetworkError(java.io.IOException()), ready)
        val engine = engine(api)
        engine.start()
        pass(2_000)
        assertEquals(2, api.prepares)
        assertEquals(1, engine.state.value.page!!.generation)
    }
}

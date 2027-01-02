package app.pickleclone

import android.text.InputType
import android.view.inputmethod.EditorInfo
import android.webkit.WebView
import android.view.View
import android.view.ViewGroup
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.platform.LocalView
import androidx.compose.runtime.mutableStateOf
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.serialization.json.Json
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.interpreter.resolveBundle
import app.pickleclone.interpreter.toValue
import app.pickleclone.live.Takeovers
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.LivePhase
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.LiveCountdown
import app.pickleclone.protocol.RedeemResponse
import app.pickleclone.protocol.UserSummary
import app.pickleclone.ui.live.LIVE_SURFACE_TAG
import app.pickleclone.ui.live.LiveWebClient
import app.pickleclone.ui.live.TakeoverCard
import app.pickleclone.ui.live.TakeoverCardActions
import app.pickleclone.ui.live.TakeoverHost
import app.pickleclone.ui.live.breakable
import app.pickleclone.ui.live.keepEnd
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowViewRootImpl
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TakeoverTest {
    @get:Rule
    val rule = createComposeRule()

    private val fake = FakeServer()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    private val requestId = "11111111-1111-4111-8111-111111111111"

    @After
    fun tearDown() {
        scope.cancel()
        fake.shutdown()
    }

    private fun takeovers(liveUrl: String = "https://live.example.test", pollMs: Long = 3_000): Takeovers {
        val api = PickleApi(fake.baseUrl)
        val sessions = SessionManager(api, InMemorySessionStore())
        sessions.signIn(RedeemResponse("access", "refresh", 3600, UserSummary("u1", "u@example.test", "u")))
        return Takeovers(api, sessions, scope, liveUrl, now = { 0 }, pollMs = pollMs)
    }

    private fun bundleFile(name: String) = File(System.getProperty("pickle.fixtures")!!, "bundles/$name").readText()

    private fun card(state: String, actions: TakeoverCardActions, now: String = "2026-12-23T04:00:00Z") {
        val node = resolveBundle(parseBundle(bundleFile("takeover-card.bundle.json"))!!, Json.parseToJsonElement(state).toValue(), now)!!
        rule.setContent { PickleTheme { TakeoverCard(node, now, actions) } }
    }

    private fun open(holdUntil: String?) =
        """{"requestId":"$requestId","host":"shop.example","reason":"캡차가 나왔어요","status":"open","holdUntil":${holdUntil?.let { "\"$it\"" }},"doneText":null}"""

    @Test
    fun 화면을_열기_전_카드는_다_했어요_없이_남은_시간과_경고를_보인다() {
        val calls = mutableListOf<String>()
        card(
            open("2026-12-23T04:09:30Z"),
            TakeoverCardActions(canOpen = true, onOpen = { _, host -> calls += "open $host" }, onAnswer = { _, done -> calls += "done=$done" }),
        )
        rule.onNodeWithText("shop.example").assertExists()
        rule.onNodeWithText("피클: 캡차가 나왔어요").assertExists()
        rule.onNodeWithText("조작 없으면 닫힘").assertExists()
        rule.onNodeWithText("9:30").assertExists()
        rule.onNodeWithText("다 했어요").assertDoesNotExist()
        rule.onNodeWithText("비밀번호나 카드 번호를 달라는 화면이면 사이트 주소를 먼저 확인하세요").assertExists()
        rule.onNodeWithText("브라우저 열기").performClick()
        rule.onNodeWithText("그만두기").performClick()
        // 확인을 받기 전에는 보내지 않는다.
        assertEquals(listOf("open shop.example"), calls)
        rule.onNodeWithText("계속하기").performClick()
        rule.onNodeWithText("그만두기").performClick()
        rule.onAllNodesWithText("그만두기")[1].performClick()
        assertEquals(listOf("open shop.example", "done=false"), calls)
    }

    @Test
    fun 넘겨받은_카드는_다_했어요를_보이고_live_주소가_없으면_이어서_하기가_꺼진다() {
        card(open(null), TakeoverCardActions(canOpen = takeovers("").canOpen))
        rule.onNodeWithText("브라우저 열기").assertDoesNotExist()
        rule.onNodeWithText("이어서 하기").assertIsNotEnabled()
        rule.onNodeWithText("다 했어요").assertIsEnabled()
    }

    @Test
    fun 화면을_열어_본_넘겨받은_카드는_남은_시간도_보인다() {
        card(open(null), TakeoverCardActions(canOpen = true, countdowns = mapOf(requestId to LiveCountdown(endsAtMs = 571_000, capped = false)), clock = { 1_000 }))
        rule.onNodeWithText("조작 없으면 닫힘").assertExists()
        rule.onNodeWithText("9:30").assertExists()
    }

    /** 「다 했어요」·남은 시간·그만두기 메뉴가 없다. */
    private fun assertNoAnswer() {
        rule.onNodeWithText("다 했어요").assertDoesNotExist()
        rule.onNodeWithText("조작 없으면", substring = true).assertDoesNotExist()
        rule.onNodeWithContentDescription("더보기").assertDoesNotExist()
    }

    @Test
    fun 화면을_여는_중과_열지_못한_화면에는_다_했어요가_없다() {
        fake.on("POST", "/v1/requests/$requestId/live-view/prepare", "{}", status = 202)
        fake.on("GET", "/v1/requests/$requestId/live-view", """{"status":"preparing","error":null,"url":null}""")
        val t = takeovers()
        rule.setContent { PickleTheme { TakeoverHost(t, now = { 0 }) } }
        rule.runOnIdle { t.show(requestId, "shop.example") }
        rule.onNodeWithText("화면을 여는 중").assertExists()
        rule.onNodeWithText("다 했어요").assertDoesNotExist()
        fake.on("GET", "/v1/requests/$requestId/live-view", """{"status":"failed","error":"boom","url":null}""")
        rule.waitUntil(15_000) { rule.onAllNodesWithText("다시 시도").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("다 했어요").assertDoesNotExist()
    }

    @Test
    fun 일하는_동안_보는_화면에는_답과_단추가_없고_닫히면_볼_화면이_없다고_한다() {
        fake.on("POST", "/v1/tasks/t1/live-view/prepare", "{}", status = 202)
        fake.on("GET", "/v1/tasks/t1/live-view", """{"status":"ready","error":null,"url":"https://live.example.test/s/#t"}""")
        val t = takeovers()
        rule.setContent { PickleTheme { TakeoverHost(t, now = { 0 }) } }
        rule.runOnIdle { t.view("t1") }
        rule.waitUntil(5_000) { t.open.value?.engine?.state?.value?.page != null }
        val engine = t.open.value!!.engine
        rule.runOnIdle {
            engine.pageState(1, "ready")
            engine.deadline(1, 3600, true)
        }
        assertNoAnswer()
        rule.onNodeWithText("최대", substring = true).assertDoesNotExist()
        rule.onNodeWithText("사용법").assertDoesNotExist()
        // 작업이 화면을 닫으면 페이지가 닫힘을 알리고, 다시 물은 서버는 볼 것이 없다고 한다.
        fake.on("GET", "/v1/tasks/t1/live-view", """{"status":"not_pending","error":null,"url":null}""")
        rule.runOnIdle { engine.pageState(1, "closed") }
        rule.waitUntil(5_000) { rule.onAllNodesWithText("지금은 볼 수 있는 화면이 없어요").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test
    fun 넘겨받을_수_없는_작업의_화면에는_직접_조작이_없다() {
        fake.on("POST", "/v1/tasks/t1/live-view/prepare", "{}", status = 202)
        fake.on("GET", "/v1/tasks/t1/live-view", """{"status":"ready","error":null,"url":"https://live.example.test/s/#t","takeover":false}""")
        val t = takeovers()
        rule.setContent { PickleTheme { TakeoverHost(t, now = { 0 }) } }
        rule.runOnIdle { t.view("t1") }
        rule.waitUntil(5_000) { t.open.value?.engine?.state?.value?.page != null }
        rule.runOnIdle { t.open.value!!.engine.pageState(1, "ready") }
        rule.onNodeWithText("직접 조작").assertDoesNotExist()
    }

    @Test
    fun 보던_화면에서_직접_조작을_누르면_기다렸다가_열린_요청_화면으로_바꾼다() {
        fake.on("POST", "/v1/tasks/t1/live-view/prepare", "{}", status = 202)
        fake.on("GET", "/v1/tasks/t1/live-view", """{"status":"ready","error":null,"url":"https://live.example.test/s/#t"}""")
        fake.on("POST", "/v1/tasks/t1/takeover", """{"asked":true,"requestId":null}""")
        fake.on("GET", "/v1/tasks/t1/takeover", """{"asked":true,"requestId":null}""")
        fake.on("POST", "/v1/requests/$requestId/live-view/prepare", "{}", status = 202)
        fake.on("GET", "/v1/requests/$requestId/live-view", """{"status":"ready","error":null,"url":"https://live.example.test/s/#r"}""")
        val t = takeovers(pollMs = 10)
        rule.setContent { PickleTheme { TakeoverHost(t, now = { 0 }) } }
        rule.runOnIdle { t.view("t1") }
        // 단추는 서버가 넘겨받을 수 있다고 답한 뒤에 나온다.
        rule.waitUntil(5_000) { rule.onAllNodesWithText("직접 조작").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("직접 조작").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("피클이 멈추면 바로 넘겨받아요").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("직접 조작").assertIsNotEnabled()
        fake.on("GET", "/v1/tasks/t1/takeover", """{"asked":true,"requestId":"$requestId"}""")
        rule.waitUntil(5_000) { t.open.value?.requestId == requestId }
        assert(t.open.value!!.viewOnly.not())
    }

    @Test
    fun 끝난_카드는_끝말만_남는다() {
        card("""{"requestId":"$requestId","host":"shop.example","reason":"캡차","status":"expired","holdUntil":null,"doneText":"시간이 지나 닫았어요"}""", TakeoverCardActions(canOpen = true))
        rule.onNodeWithText("시간이 지나 닫았어요").assertExists()
        rule.onNodeWithText("브라우저 열기").assertDoesNotExist()
    }

    @Test
    fun 시간이_지나_닫힌_카드는_다시_열어_달라고_할_수_있다() {
        var asked = 0
        card(
            """{"requestId":"$requestId","host":"shop.example","reason":"캡차","status":"expired","holdUntil":null,"doneText":"시간이 지나 닫았어요"}""",
            TakeoverCardActions(canOpen = true, pickleName = "콩이", onReopen = { asked++ }),
        )
        rule.onNodeWithText("콩이의 브라우저").assertExists()
        rule.onNodeWithText("다시 열어 달라고 하기").performClick()
        assertEquals(1, asked)
    }

    @Test
    fun 영상이_끊기면_끊긴_초를_보이고_조작_방법을_열_수_있다() {
        fake.on("POST", "/v1/requests/$requestId/live-view/prepare", "{}", status = 202)
        fake.on("GET", "/v1/requests/$requestId/live-view", """{"status":"ready","error":null,"url":"https://live.example.test/s/#t"}""")
        var time = 0L
        val t = takeovers()
        rule.setContent { PickleTheme { TakeoverHost(t, now = { time }) } }
        rule.runOnIdle { t.show(requestId, "shop.example") }
        rule.waitUntil(5_000) { t.open.value?.engine?.state?.value?.page != null }
        val engine = t.open.value!!.engine
        rule.runOnIdle { engine.pageState(1, "ready") }
        rule.onNodeWithText("사용법").performClick()
        rule.onNodeWithText("오른쪽 클릭").assertExists()
        rule.onNodeWithText("확대한 화면 옮기기").assertExists()
        // 엔진의 시계는 0 에 멈춰 있고 화면의 시계만 12초 뒤다.
        time = 12_000
        rule.runOnIdle { engine.pageState(1, "stalled") }
        rule.onNodeWithText("영상이 끊겼어요 · 12초", substring = true).assertExists()
    }

    @Test
    @Config(qualifiers = "+w800dp-h360dp-land")
    fun 가로_화면은_머리와_단추를_한_줄에_둔다() {
        fake.on("POST", "/v1/requests/$requestId/live-view/prepare", "{}", status = 202)
        fake.on("GET", "/v1/requests/$requestId/live-view", """{"status":"ready","error":null,"url":"https://live.example.test/s/#t"}""")
        val t = takeovers()
        rule.setContent { PickleTheme { TakeoverHost(t, now = { 0 }) } }
        rule.runOnIdle { t.show(requestId, "shop.example") }
        rule.waitUntil(5_000) { t.open.value?.engine?.state?.value?.page != null }
        rule.runOnIdle { t.open.value!!.engine.pageState(1, "ready") }
        val done = rule.onNodeWithText("다 했어요").fetchSemanticsNode().boundsInRoot
        val bar = rule.onNodeWithText("사용법").fetchSemanticsNode().boundsInRoot
        assertTrue("$bar $done", bar.top < done.bottom && done.top < bar.bottom)
    }

    @Test
    fun 빌드한_live_출처만_연다() {
        val t = takeovers()
        assertTrue(t.allowed("https://live.example.test/s/#token"))
        for (url in listOf("http://live.example.test/s/", "https://live.example.test:8443/s/", "https://live.example.test.evil.test/", "file:///etc/hosts", "javascript:alert(1)")) {
            assertFalse(url, t.allowed(url))
        }
        takeovers("").run {
            show(requestId, "shop.example")
            assertNull(open.value)
        }
    }

    @Test
    fun 답을_보내지_못하면_다시_보낼_수_있다() {
        val t = takeovers()
        val path = "/v1/requests/$requestId/takeover/done"
        fake.on("POST", path, """{"error":"busy"}""", status = 503)
        t.answer(requestId, true)
        rule.waitUntil(5_000) { t.answers.value[requestId]?.failed == true }
        fake.on("POST", path, """{"request":"answered"}""")
        t.answer(requestId, true)
        rule.waitUntil(5_000) { requestId !in t.answers.value }
    }

    @Test
    fun 직접_조작_화면은_WebView_를_가두고_손짓을_페이지에_넘긴다() {
        fake.on("POST", "/v1/requests/$requestId/live-view/prepare", "{}", status = 202)
        fake.on("GET", "/v1/requests/$requestId/live-view", """{"status":"ready","error":null,"url":"https://live.example.test/s/#t"}""")
        val t = takeovers()
        var root: ViewGroup? = null
        rule.setContent {
            root = LocalView.current.rootView as ViewGroup
            PickleTheme { TakeoverHost(t, now = { 0 }) }
        }
        rule.runOnIdle { t.show(requestId, "shop.example") }
        rule.waitUntil(5_000) { t.open.value?.engine?.state?.value?.page != null }
        rule.onNodeWithText("shop.example").assertExists()
        rule.onNodeWithText("화면을 여는 중").assertExists()

        rule.waitForIdle()
        val web = rule.runOnIdle { findWebView(root!!)!! }
        with(web.settings) {
            assertTrue(javaScriptEnabled)
            assertFalse(allowFileAccess)
            assertFalse(allowContentAccess)
            assertFalse(domStorageEnabled)
        }
        assertEquals(1, shadowOf(web).webChromeClient.defaultVideoPoster!!.width)
        assertEquals("https://live.example.test/s/#t", shadowOf(web).lastLoadedUrl)
        // 키보드에 학습·추천을 끄라고 알리고, 여러 줄 글 입력은 그대로 둔다.
        val multiline = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
        val ime = EditorInfo().apply { inputType = multiline }
        rule.runOnIdle { web.onCreateInputConnection(ime) }
        assertEquals(EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING, ime.imeOptions and EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING)
        assertEquals(multiline or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS, ime.inputType)

        val engine = t.open.value!!.engine
        rule.runOnIdle {
            engine.pageState(1, "ready")
            engine.host(1, "")
            engine.deadline(1, 250, true)
        }
        rule.onNodeWithText("알 수 없는 화면").assertExists()
        rule.onNodeWithText("최대 4:10").assertExists()
        rule.onNodeWithTag(LIVE_SURFACE_TAG).performTouchInput { click(topLeft + androidx.compose.ui.geometry.Offset(10f, 20f)) }
        rule.runOnIdle { assertTrue(shadowOf(web).lastEvaluatedJavascript, shadowOf(web).lastEvaluatedJavascript.startsWith("window.pickleLive&&window.pickleLive.tap(")) }
        rule.onNodeWithText("가운데로").performClick()
        rule.runOnIdle { assertEquals("window.pickleLive&&window.pickleLive.center()", shadowOf(web).lastEvaluatedJavascript) }

        rule.onNodeWithText("다 했어요").assertIsEnabled()
        rule.runOnIdle { engine.pageState(1, "replaced") }
        rule.onNodeWithText("다른 기기에서 열었어요").assertExists()
        assertEquals(LivePhase.Replaced, engine.state.value.phase)
        assertNoAnswer()
        rule.onNodeWithText("닫기").performClick()
        rule.runOnIdle { assertNull(t.open.value) }
    }

    @Test
    fun 화면을_연_채_시간이_다_되면_끝난_요청이라_하고_손짓이_가지_않는다() {
        fake.on("POST", "/v1/requests/$requestId/live-view/prepare", "{}", status = 202)
        fake.on("GET", "/v1/requests/$requestId/live-view", """{"status":"ready","error":null,"url":"https://live.example.test/s/#t"}""")
        val t = takeovers()
        rule.setContent { PickleTheme { TakeoverHost(t, now = { 0 }) } }
        rule.runOnIdle { t.show(requestId, "shop.example") }
        rule.waitUntil(5_000) { t.open.value?.engine?.state?.value?.page != null }
        val engine = t.open.value!!.engine
        rule.runOnIdle { engine.pageState(1, "ready") }
        rule.onNodeWithTag(LIVE_SURFACE_TAG).assertExists()

        // 만료: live 가 세션을 끝냈다고 알리고 api 는 닫힌 요청이라고 답한다.
        fake.on("GET", "/v1/requests/$requestId/live-view", """{"status":"not_pending","error":null,"url":null}""")
        rule.runOnIdle { engine.pageState(1, "closed") }
        // 엔진 상태는 화면보다 먼저 바뀐다. 화면에 뜬 것을 기다린다.
        rule.waitUntil(5_000) { rule.onAllNodesWithText("끝난 요청이에요", substring = true).fetchSemanticsNodes().isNotEmpty() }
        assertEquals(LivePhase.NotPending, engine.state.value.phase)
        rule.onNodeWithTag(LIVE_SURFACE_TAG).assertDoesNotExist()
        assertNoAnswer()
        rule.onNodeWithText("닫기").assertExists()
    }

    /** 실제 창처럼 `ViewTreeObserver` 까지 알린다. Compose 는 창 초점을 거기서 받는다. */
    private fun windowFocus(view: View, focused: Boolean) =
        Shadow.extract<ShadowViewRootImpl>(view.rootView.parent).callWindowFocusChanged(focused)

    @Test
    fun 자판이_뜬_채_돌아오거나_다시_붙으면_글칸에_초점을_다시_준다() {
        fake.on("POST", "/v1/requests/$requestId/live-view/prepare", "{}", status = 202)
        fake.on("GET", "/v1/requests/$requestId/live-view", """{"status":"ready","error":null,"url":"https://live.example.test/s/#t"}""")
        val t = takeovers()
        var root: ViewGroup? = null
        var view: View? = null
        rule.setContent {
            view = LocalView.current
            root = LocalView.current.rootView as ViewGroup
            PickleTheme { TakeoverHost(t, now = { 0 }) }
        }
        rule.runOnIdle { t.show(requestId, "shop.example") }
        rule.waitUntil(5_000) { t.open.value?.engine?.state?.value?.page != null }
        val engine = t.open.value!!.engine
        rule.runOnIdle { engine.pageState(1, "ready") }
        val focus = "window.pickleLive&&window.pickleLive.keyboard(true)"
        fun web() = rule.runOnIdle { findWebView(root!!)!! }
        val first = web()
        rule.runOnIdle {
            val ime = WindowInsetsCompat.Builder().setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, 300)).build()
            ViewCompat.dispatchApplyWindowInsets(view!!, ime)
        }
        rule.runOnIdle { assertEquals(focus, shadowOf(first).lastEvaluatedJavascript) }

        // 다른 앱에 다녀왔다.
        rule.runOnIdle {
            windowFocus(view!!, false)
            first.evaluateJavascript("away()", null)
        }
        rule.waitForIdle()
        rule.runOnIdle { windowFocus(view!!, true) }
        rule.runOnIdle { assertEquals(focus, shadowOf(first).lastEvaluatedJavascript) }

        // 다시 연결: 새 페이지에도 준다.
        rule.runOnIdle { engine.pageState(1, "closed") }
        rule.waitUntil(5_000) { engine.state.value.page?.generation == 2 }
        rule.waitForIdle()
        rule.runOnIdle { engine.pageState(2, "ready") }
        val second = web()
        rule.runOnIdle { assertEquals(focus, shadowOf(second).lastEvaluatedJavascript) }
    }

    @Test
    fun 끝난_요청_화면에는_다_했어요와_남은_시간이_없고_닫기가_있다() {
        fake.on("POST", "/v1/requests/$requestId/live-view/prepare", "{}", status = 202)
        fake.on("GET", "/v1/requests/$requestId/live-view", """{"status":"not_pending","error":null,"url":null}""")
        val t = takeovers()
        rule.setContent { PickleTheme { TakeoverHost(t, now = { 0 }) } }
        rule.runOnIdle { t.show(requestId, "shop.example") }
        rule.waitUntil(5_000) { rule.onAllNodesWithText("끝난 요청이에요", substring = true).fetchSemanticsNodes().isNotEmpty() }
        assertNoAnswer()
        rule.onNodeWithText("닫기").performClick()
        rule.runOnIdle { assertNull(t.open.value) }
    }

    @Test
    fun WebView_는_live_밖으로_가지_않는다() {
        val client = LiveWebClient(takeovers()::allowed, lost = {}, gone = {})
        fun request(url: String) = object : android.webkit.WebResourceRequest {
            override fun getUrl() = android.net.Uri.parse(url)
            override fun isForMainFrame() = true
            override fun isRedirect() = false
            override fun hasGesture() = true
            override fun getMethod() = "GET"
            override fun getRequestHeaders() = emptyMap<String, String>()
        }
        val web = WebView(androidx.test.core.app.ApplicationProvider.getApplicationContext())
        assertTrue(client.shouldOverrideUrlLoading(web, request("https://shop.example/")))
        assertEquals(403, client.shouldInterceptRequest(web, request("https://shop.example/a.js"))!!.statusCode)
        assertNull(client.shouldInterceptRequest(web, request("https://live.example.test/s/page.js")))
    }

    @Test
    fun 주_화면의_오류만_페이지를_잃은_것으로_본다() {
        var lost = 0
        val client = LiveWebClient(takeovers()::allowed, lost = { lost++ }, gone = {})
        val web = WebView(androidx.test.core.app.ApplicationProvider.getApplicationContext())
        fun fail(mainFrame: Boolean) = client.onReceivedHttpError(
            web,
            object : android.webkit.WebResourceRequest {
                override fun getUrl() = android.net.Uri.parse("https://live.example.test/s/")
                override fun isForMainFrame() = mainFrame
                override fun isRedirect() = false
                override fun hasGesture() = false
                override fun getMethod() = "GET"
                override fun getRequestHeaders() = emptyMap<String, String>()
            },
            android.webkit.WebResourceResponse("text/plain", "utf-8", null),
        )
        fail(mainFrame = false)
        assertEquals(0, lost)
        fail(mainFrame = true)
        assertEquals(1, lost)
    }

    @Test
    fun `펼친 주소는 점과 쌍점 앞에서만 나눌 자리를 둔다`() {
        assertEquals("shop\u200B.example\u200B:55402", breakable("shop.example:55402"))
    }

    private fun findWebView(group: ViewGroup): WebView? {
        for (i in 0 until group.childCount) {
            val child = group.getChildAt(i)
            if (child is WebView) return child
            if (child is ViewGroup) findWebView(child)?.let { return it }
        }
        return null
    }

    @Test
    fun 긴_주소는_앞을_덜어_등록_도메인_쪽을_남긴다() {
        assertEquals("shop.example", keepEnd("shop.example") { true })
        assertEquals("…example.co.kr", keepEnd("login.bank.example.co.kr") { it.length <= 15 })
        // 「…」 뒤에 점이 붙어 「….」로 보이지 않는다.
        assertEquals("…co.kr", keepEnd("a.example.co.kr") { it.length <= 7 })
    }
}

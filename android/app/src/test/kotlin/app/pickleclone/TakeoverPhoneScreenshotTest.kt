package app.pickleclone

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Looper
import android.view.View
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.serialization.json.Json
import app.pickleclone.call.CallBackend
import app.pickleclone.call.CallController
import app.pickleclone.call.CallForeground
import app.pickleclone.call.CallPhase
import app.pickleclone.call.CallTransport
import app.pickleclone.call.CallUi
import app.pickleclone.call.PhoneBackend
import app.pickleclone.call.PhoneCallController
import app.pickleclone.call.TransportEvent
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.interpreter.resolveBundle
import app.pickleclone.interpreter.toValue
import app.pickleclone.live.Takeovers
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.CallJoin
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.PhoneCall
import app.pickleclone.protocol.PhoneLine
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.StoredSession
import app.pickleclone.protocol.RedeemResponse
import app.pickleclone.protocol.UserSummary
import app.pickleclone.ui.call.CallEndedLine
import app.pickleclone.ui.call.CallEntry
import app.pickleclone.ui.call.CallScreen
import app.pickleclone.ui.call.CollapsedCallCard
import app.pickleclone.ui.call.LocalCall
import app.pickleclone.ui.call.PhoneHost
import app.pickleclone.ui.call.PhoneQuestion
import app.pickleclone.ui.call.PhoneRecordScreen
import app.pickleclone.live.TakeoverAnswer
import app.pickleclone.ui.live.TakeoverCard
import app.pickleclone.ui.live.TakeoverCardActions
import app.pickleclone.ui.live.TakeoverHost
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.ui.proactive.ProactiveUi
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import org.junit.Assert.assertEquals
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * 직접 하기와 통화 화면을 상태마다 그린다. 그림 파일은 폴더를 줄 때만 남긴다:
 * ./gradlew :app:testProdDebugUnitTest --tests '*TakeoverPhoneScreenshotTest' -Ppickle.screenshotDir=<폴더> (android/ 기준)
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "+w360dp-h640dp-xhdpi")
class TakeoverPhoneScreenshotTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val server = FakeServer()
    private val requestId = "11111111-1111-4111-8111-111111111111"
    private var shown by mutableStateOf<Pair<String, @Composable () -> Unit>>("" to {})

    @After
    fun tearDown() = server.shutdown()

    private fun start() = rule.setContent {
        PickleTheme {
            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                key(shown.first) { Box { shown.second() } }
            }
        }
    }

    /** [slot] 이 같은 화면들은 컴포지션을 이어 쓴다. */
    private fun shoot(name: String, waitFor: String? = null, slot: String = name, content: @Composable () -> Unit) {
        rule.runOnIdle { shown = slot to content }
        if (waitFor != null) await(waitFor)
        save(name)
    }

    private fun await(text: String) = rule.waitUntil(5_000) {
        rule.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()
    }

    private fun save(name: String) {
        rule.waitForIdle()
        val view: View = rule.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        val dir = System.getProperty("pickle.screenshotDir").orEmpty()
        if (dir.isEmpty()) return
        File(dir).mkdirs()
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test
    fun 직접_하기() {
        server.on("POST", "/v1/requests/$requestId/live-view/prepare", "{}", status = 202)
        val api = PickleApi(server.baseUrl)
        val sessions = SessionManager(api, InMemorySessionStore())
        sessions.signIn(RedeemResponse("access", "refresh", 3600, UserSummary("u1", "u@example.test", "u")))
        val takeovers = Takeovers(api, sessions, CoroutineScope(Dispatchers.Main.immediate), "https://live.example.test", now = { 0 })
        val bundle = parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/takeover-card.bundle.json").readText())!!
        fun card(status: String, holdUntil: String?, doneText: String?, actions: TakeoverCardActions): @Composable () -> Unit {
            fun json(v: String?) = v?.let { "\"$it\"" }
            val state = """{"requestId":"$requestId","host":"checkout.shop.example","reason":"사람인지 확인하는 화면이 나왔어요","status":"$status","holdUntil":${json(holdUntil)},"doneText":${json(doneText)}}"""
            val node = resolveBundle(bundle, Json.parseToJsonElement(state).toValue(), "2026-12-23T04:00:00Z")!!
            return { Box(Modifier.padding(PickleTheme.spacing.md)) { TakeoverCard(node, "2026-12-23T04:00:00Z", actions) } }
        }
        val open = TakeoverCardActions(canOpen = true)
        start()
        shoot("takeover-card", content = card("open", "2026-12-23T04:02:59Z", null, open))
        shoot("takeover-card-doing", content = card("open", null, null, open))
        shoot("takeover-card-send-failed", content = card("open", null, null, TakeoverCardActions(canOpen = true, answers = mapOf(requestId to TakeoverAnswer(done = true, failed = true)))))
        shoot("takeover-card-done", content = card("done", null, "직접 끝냈어요", open))

        fun status(value: String) = server.on(
            "GET",
            "/v1/requests/$requestId/live-view",
            """{"status":"$value","error":null,"url":${if (value == "ready") "\"https://live.example.test/s/#t\"" else "null"}}""",
        )
        fun screen(name: String, answer: String, text: String) {
            status(answer)
            rule.runOnIdle { takeovers.show(requestId, "checkout.shop.example") }
            // 앱처럼 TakeoverHost 하나를 쓴다. 새로 만들면 앞 host 의 WebView 가 쓴 토큰을 다시 열려다 2초 뒤에야 새 주소를 받는다.
            shoot(name, text, slot = "takeover") { TakeoverHost(takeovers, now = { 0 }) }
        }
        screen("takeover-opening", "preparing", "화면을 여는 중")
        rule.runOnIdle { takeovers.hide() }
        screen("takeover-closed", "not_pending", "끝난 요청이에요")
        rule.runOnIdle { takeovers.hide() }
        screen("takeover-full", "ready", "checkout.shop.example")
        rule.waitUntil(5_000) {
            shadowOf(Looper.getMainLooper()).idle()
            takeovers.open.value?.engine?.state?.value?.page != null
        }
        val engine = takeovers.open.value!!.engine
        rule.runOnIdle {
            engine.pageState(1, "ready")
            engine.deadline(1, 179, false)
        }
        save("takeover-full")
        rule.onNodeWithText("트랙패드").performClick()
        rule.runOnIdle { engine.host(1, "secure-login.account-verify.shop.garammart.example.co.kr") }
        save("takeover-full-trackpad-long-host")
        rule.runOnIdle { engine.pageState(1, "replaced") }
        save("takeover-replaced")
    }

    @Test
    @Config(qualifiers = "+w800dp-h360dp-land-xhdpi")
    fun 가로_통화() {
        start()
        shoot("phone-voice-call-land") { CallScreen(CallUi("콩이", CallPhase.Active, activeSince = 0), { 84_000 }, {}, {}, {}, {}) }
        // 상대 이름과 통화 시간이 잘리지 않고 다 보인다.
        listOf("콩이", "1:24").forEach { text ->
            val node = rule.onNodeWithText(text)
            val whole = node.getUnclippedBoundsInRoot()
            val seen = node.fetchSemanticsNode().boundsInRoot
            val height = with(rule.density) { (whole.bottom - whole.top).toPx() }
            assertEquals(text, height, seen.height, 1f)
        }
    }

    @Test
    fun 연습_전화() = phoneStates("")

    @Test
    fun 연습_전화_큰_글씨() {
        RuntimeEnvironment.setFontScale(2f)
        phoneStates("-large")
    }

    private fun phoneStates(suffix: String) {
        val events = MutableSharedFlow<ServerEvent.Proactive>(extraBufferCapacity = 4)
        var status = "calling"
        var onEvent: (TransportEvent) -> Unit = {}
        val phone = PhoneCallController(
            CoroutineScope(Dispatchers.Unconfined),
            object : PhoneBackend {
                override suspend fun list() = ApiResult.Ok(listOf(PhoneCall("p1", "한식당", status)))

                override suspend fun get(id: String) = ApiResult.Ok(PhoneCall(id, "한식당", status))

                override suspend fun lines(id: String) = ApiResult.Ok(listOf(PhoneLine(1, "pickle", "안녕하세요, 저녁 7시에 2명 예약하려고 해요.")))

                override suspend fun pickUp(id: String) = ApiResult.Ok(CallJoin("c1", "ws://lk", "t"))

                override suspend fun decline(id: String) = ApiResult.Ok(Unit)

                override suspend fun end(id: String, notJoined: Boolean) = ApiResult.Ok(Unit)

                override suspend fun script(id: String, script: String) = ApiResult.Ok(Unit)
            },
            {
                object : CallTransport {
                    override suspend fun connect(url: String, token: String, onEvent_: (TransportEvent) -> Unit) {
                        onEvent = onEvent_
                    }

                    override suspend fun setMuted(muted: Boolean) = Unit

                    override fun setSpeaker(on: Boolean) = Unit

                    override fun close() = Unit
                }
            },
            noForeground,
            events,
            { "연습 전화" },
        )
        var questions by mutableStateOf(emptyList<PhoneQuestion>())
        start()
        shoot("phone-ringing$suffix", "받기") { PhoneHost(phone, questions = questions) }
        rule.runOnIdle { phone.pickUp() }
        rule.runOnIdle {
            status = "active"
            onEvent(TransportEvent.AgentJoined)
            events.tryEmit(changed("active"))
        }
        save("phone-before-talk$suffix")
        rule.runOnIdle { questions = listOf(PhoneQuestion("p1", "q1", "7시는 자리가 없는데 8시는 어떠세요?")) }
        save("phone-asking$suffix")
        rule.runOnIdle { questions = emptyList() }
        rule.runOnIdle { phone.micDenied(blocked = true) }
        save("phone-mic-blocked-call$suffix")
        shadowOf(ApplicationProvider.getApplicationContext<Application>()).grantPermissions(android.Manifest.permission.RECORD_AUDIO)
        rule.runOnIdle { phone.talk() }
        rule.runOnIdle { phone.talk() }
        save("phone-talking-muted$suffix")
        rule.runOnIdle {
            status = "completed"
            events.tryEmit(changed("completed"))
        }
        save("phone-ended$suffix")
    }

    @Test
    fun 음성_통화() {
        val calls = CallController(
            CoroutineScope(Dispatchers.Unconfined),
            object : CallBackend {
                override suspend fun create(): ApiResult<CallJoin> = ApiResult.Ok(CallJoin("c1", "ws://lk", "t"))

                override suspend fun end(callId: String, reason: String) = Unit
            },
            {
                object : CallTransport {
                    override suspend fun connect(url: String, token: String, onEvent: (TransportEvent) -> Unit) = onEvent(TransportEvent.AgentJoined)

                    override suspend fun setMuted(muted: Boolean) = Unit

                    override fun setSpeaker(on: Boolean) = Unit

                    override fun close() = Unit
                }
            },
            noForeground,
            MutableSharedFlow(),
            { 0L },
        )
        val ui = CallUi("콩이", CallPhase.Active, activeSince = 0)
        start()
        shoot("phone-voice-call") { CallScreen(ui.copy(speaker = true), { 84_000 }, {}, {}, {}, {}) }
        shoot("phone-voice-muted") { CallScreen(ui.copy(muted = true), { 84_000 }, {}, {}, {}, {}) }
        rule.runOnIdle {
            calls.start("콩이")
            calls.collapse()
        }
        shoot("phone-collapsed") {
            CompositionLocalProvider(LocalCall provides CallEntry(calls, { 84_000 }) { null }) { CollapsedCallCard() }
        }
        shoot("phone-mic-blocked") { CallEndedLine("마이크를 허용해야 통화할 수 있어요", {}, {}) }
    }

    @Test
    fun 전화_기록() {
        val harness = Harness(server).also { it.store.save(StoredSession("access", "refresh", "u1")) }
        val proactive = ProactiveServer(harness.api, harness.sessions, MutableSharedFlow())
        server.on(
            "GET",
            "/v1/phone-calls/p1",
            """{"phoneCall":{"id":"p1","label":"한식당","title":null,"purpose":"예약","status":"completed","practice":true,"archived":false,"createdAt":"2026-01-01T03:00:00.000Z"},"lines":[{"seq":1,"speaker":"pickle","text":"안녕하세요, 저녁 7시에 2명 예약하려고 해요.","createdAt":"2026-01-01T03:00:00.000Z"},{"seq":2,"speaker":"other","text":"네, 성함이 어떻게 되세요?","createdAt":"2026-01-01T03:00:00.000Z"}]}""",
        )
        start()
        shoot("phone-record", "예약하려고") {
            CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive)) { PhoneRecordScreen("p1") {} }
        }
    }

    private fun changed(status: String) = ServerEvent.Proactive(
        1,
        "phone.changed",
        kotlinx.serialization.json.buildJsonObject {
            put("phoneCallId", kotlinx.serialization.json.JsonPrimitive("p1"))
            put("status", kotlinx.serialization.json.JsonPrimitive(status))
        },
    )

    private val noForeground = object : CallForeground {
        override fun start(pickleName: String) = Unit

        override fun stop() = Unit
    }
}

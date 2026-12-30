package app.pickleclone

import app.pickleclone.protocol.parseServerEvent
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import app.pickleclone.protocol.PhoneLine
import android.app.Application
import android.app.NotificationManager
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.lifecycle.Lifecycle
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import app.pickleclone.call.CallForeground
import app.pickleclone.call.CallTransport
import app.pickleclone.call.PhoneBackend
import app.pickleclone.call.PhoneCallController
import app.pickleclone.call.PhonePhase
import app.pickleclone.call.TransportEvent
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.interpreter.toValue
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.CallJoin
import app.pickleclone.protocol.PhoneCall
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.StoredSession
import app.pickleclone.push.AppForeground
import app.pickleclone.push.PushNotifier
import app.pickleclone.ui.call.PhoneHost
import app.pickleclone.ui.call.PhoneQuestion
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveCard
import app.pickleclone.ui.proactive.ProactiveUi
import app.pickleclone.ui.proactive.proactiveCardFor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** 연습 전화의 카드·받는 화면·알림(가짜 전송). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class PhoneCallTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val context: Application = ApplicationProvider.getApplicationContext()

    private class FakeTransport : CallTransport {
        var onEvent: (TransportEvent) -> Unit = {}
        var muted: Boolean? = null
        var closed = false

        override suspend fun connect(url: String, token: String, onEvent: (TransportEvent) -> Unit) {
            this.onEvent = onEvent
        }

        override suspend fun setMuted(muted: Boolean) {
            this.muted = muted
        }

        override fun setSpeaker(on: Boolean) = Unit

        override fun close() {
            closed = true
        }
    }

    private val calls = mutableListOf<PhoneCall>()
    private val lines = mutableListOf<PhoneLine>()
    private var pickUp: ApiResult<CallJoin> = ApiResult.Ok(CallJoin("c1", "ws://lk", "t"))
    private val sent = mutableListOf<String>()
    private val service = mutableListOf<String>()
    private val cancelled = mutableListOf<String>()
    private val transport = FakeTransport()
    private val events = MutableSharedFlow<ServerEvent.Proactive>(extraBufferCapacity = 4)

    private val phone = PhoneCallController(
        CoroutineScope(Dispatchers.Unconfined),
        object : PhoneBackend {
            override suspend fun list(): ApiResult<List<PhoneCall>> = ApiResult.Ok(calls.toList())

            override suspend fun get(id: String): ApiResult<PhoneCall> =
                calls.firstOrNull { it.id == id }?.let { ApiResult.Ok(it) } ?: ApiResult.Failure(404, null)

            override suspend fun lines(id: String): ApiResult<List<PhoneLine>> = ApiResult.Ok(lines.toList())

            override suspend fun pickUp(id: String) = pickUp.also { sent += "pick-up $id" }

            override suspend fun decline(id: String): ApiResult<Unit> = ApiResult.Ok(Unit).also { sent += "decline $id" }

            override suspend fun end(id: String, notJoined: Boolean): ApiResult<Unit> =
                ApiResult.Ok(Unit).also { sent += if (notJoined) "end $id not_joined" else "end $id" }

            override suspend fun script(id: String, script: String): ApiResult<Unit> = ApiResult.Ok(Unit).also { sent += "script $id $script" }
        },
        { transport },
        object : CallForeground {
            override fun start(pickleName: String) {
                service += "start"
            }

            override fun stop() {
                service += "stop"
            }
        },
        events,
        { "연습 전화" },
        onCancelled = { cancelled += it },
    )

    private var questions = emptyList<PhoneQuestion>()

    private fun show() {
        rule.setContent { PickleTheme { PhoneHost(phone, questions = questions) } }
    }

    private fun changed(status: String, id: String = "p1") = rule.runOnIdle {
        events.tryEmit(ServerEvent.Proactive(1, "phone.changed", buildJsonObject { put("phoneCallId", id); put("status", status) }))
    }

    private fun ringing() {
        calls += PhoneCall("p1", "한식당", "calling")
        show()
        rule.onNodeWithText("연습 전화 · 내가 한식당 역할").assertExists()
    }

    private fun pickedUp() {
        ringing()
        rule.onNodeWithText("받기").performClick()
        rule.runOnIdle { transport.onEvent(TransportEvent.AgentJoined) }
    }

    @Test
    fun 열_때_거는_중인_전화가_없으면_아무것도_안_띄운다() {
        calls += PhoneCall("p0", "한식당", "completed")
        show()
        rule.onNodeWithText("받기").assertDoesNotExist()
        rule.runOnIdle { assertNull(phone.state.value) }
    }

    @Test
    fun 거는_중이_되면_받는_화면이_뜨고_거절하면_닫힌다() {
        show()
        calls += PhoneCall("p1", "한식당", "calling")
        changed("calling")
        rule.onNodeWithText("연습 전화 · 내가 한식당 역할").assertExists()
        rule.onNodeWithText("거절").performClick()
        rule.onNodeWithText("받기").assertDoesNotExist()
        rule.runOnIdle { assertEquals(listOf("decline p1"), sent) }
    }

    @Test
    fun 받으면_대본이_기본이고_마이크는_켜지_않는다() {
        ringing()
        rule.onNodeWithText("받기").performClick()
        rule.onNodeWithText("연결 중").assertExists()
        rule.onNodeWithText("바로 승낙").assertIsNotEnabled()
        changed("active")
        rule.runOnIdle { transport.onEvent(TransportEvent.AgentJoined) }
        for (label in listOf("다른 시각을 제안", "선결제를 요구", "카드에 없는 것을 물음", "중간에 끊음", "직접 말하기")) {
            rule.onNodeWithText(label).assertIsEnabled()
        }
        rule.onNodeWithText("바로 승낙").performClick()
        rule.onNodeWithText("선결제를 요구").assertDoesNotExist()
        rule.onNodeWithText("대본 · 바로 승낙").assertExists()
        rule.onNodeWithText("바로 승낙").assertDoesNotExist()
        changed("completed")
        rule.onNodeWithText("연습 전화 · 내가 한식당 역할").assertDoesNotExist()
        rule.runOnIdle {
            assertEquals(listOf("pick-up p1", "script p1 accept"), sent)
            assertNull(transport.muted)
            assertTrue(service.isEmpty() && transport.closed)
        }
    }

    @Test
    fun 취소된_전화를_알면_알림을_거두라고_알린다() {
        show()
        // 받는 화면이 없을 때도(알림만 떠 있다).
        changed("cancelled")
        rule.runOnIdle { assertEquals(listOf("p1"), cancelled) }
        calls += PhoneCall("p2", "치과", "cancelled")
        rule.runOnIdle { phone.check() }
        rule.runOnIdle { assertEquals(listOf("p1", "p2"), cancelled) }
        rule.runOnIdle { phone.open("p2", tapped = true) }
        rule.runOnIdle { assertEquals(listOf("p1", "p2", "p2"), cancelled) }
    }

    @Test
    fun 받는_화면에도_주인_질문이_뜬다() {
        questions = listOf(PhoneQuestion("p1", "q1", "창가 자리로 드릴까요?"))
        pickedUp()
        rule.onNodeWithText("피클이 나에게 묻는 것").assertExists()
        rule.onNodeWithText("창가 자리로 드릴까요?").assertExists()
        rule.onNodeWithText("보내기").assertExists()
    }

    @Test
    fun 직접_말하기는_권한이_있으면_마이크를_켜고_끊기로_끝낸다() {
        shadowOf(context).grantPermissions(android.Manifest.permission.RECORD_AUDIO)
        pickedUp()
        rule.onNodeWithText("직접 말하기").performClick()
        rule.onNodeWithText("바로 승낙").assertDoesNotExist()
        rule.runOnIdle { assertEquals(false, transport.muted) }
        rule.onNodeWithText("음소거").assertIsOff().performClick()
        rule.onNodeWithText("음소거").assertIsOn()
        rule.onNodeWithText("켜짐 · 내 말이 안 들려요", useUnmergedTree = true).assertExists()
        rule.onNodeWithText("끊기").performClick()
        rule.onNodeWithText("끊기").assertDoesNotExist()
        rule.runOnIdle {
            assertEquals(listOf("pick-up p1", "end p1"), sent)
            assertEquals(listOf("start", "stop"), service)
        }
    }

    @Test
    fun 마이크를_거절해도_전화는_남는다() {
        pickedUp()
        rule.runOnIdle { phone.micDenied() }
        rule.onNodeWithText("마이크를 허용해야 직접 말할 수 있어요").assertExists()
        rule.runOnIdle { assertEquals(PhonePhase.Active, phone.state.value!!.phase) }
    }

    @Test
    fun 마이크_권한_창이_더_뜨지_않으면_설정_단추를_함께_보인다() {
        pickedUp()
        rule.runOnIdle { phone.micDenied(blocked = true) }
        rule.onNodeWithText("마이크를 허용해야 직접 말할 수 있어요").assertExists()
        rule.onNodeWithText("설정 열기").performClick()
        rule.runOnIdle { assertEquals(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, shadowOf(rule.activity).nextStartedActivity.action) }
        rule.onNodeWithText("직접 말하기").assertIsNotEnabled()
        // 설정에서 켜고 돌아오면 다시 말할 수 있다.
        shadowOf(context).grantPermissions(android.Manifest.permission.RECORD_AUDIO)
        rule.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        rule.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        rule.onNodeWithText("직접 말하기").performClick()
        rule.onNodeWithText("설정 열기").assertDoesNotExist()
        rule.runOnIdle { assertEquals(false, transport.muted) }
    }

    @Test
    fun 시간이_지난_전화는_이미_끝났다고_알린다() {
        ringing()
        calls[0] = PhoneCall("p1", "한식당", "no_answer")
        changed("no_answer")
        rule.onNodeWithText("이미 끝난 전화예요").assertExists()
        rule.onNodeWithText("닫기").performClick()
        rule.onNodeWithText("이미 끝난 전화예요").assertDoesNotExist()
    }

    @Test
    fun 끝난_전화를_받거나_알림으로_열면_안내한다() {
        ringing()
        pickUp = ApiResult.Failure(409, null)
        rule.onNodeWithText("받기").performClick()
        rule.onNodeWithText("이미 끝난 전화예요").assertExists()
        rule.onNodeWithText("닫기").performClick()
        rule.runOnIdle {
            calls[0] = PhoneCall("p1", "한식당", "cancelled")
            phone.open("p1", tapped = true)
        }
        rule.onNodeWithText("이미 끝난 전화예요").assertExists()
        rule.runOnIdle { assertNull(phone.record.value) }
    }

    @Test
    fun 연결되기_전에_끊으면_not_joined_로_알린다() {
        ringing()
        rule.onNodeWithText("받기").performClick()
        rule.onNodeWithText("끊기").performClick()
        rule.runOnIdle { assertEquals(listOf("pick-up p1", "end p1 not_joined"), sent) }
    }

    @Test
    fun 방에_들어온_뒤_연결에_실패하면_not_joined_로_끝낸다() {
        ringing()
        rule.onNodeWithText("받기").performClick()
        rule.runOnIdle { transport.onEvent(TransportEvent.Disconnected) }
        rule.onNodeWithText("통화를 연결하지 못했어요").assertExists()
        rule.runOnIdle { assertEquals(listOf("pick-up p1", "end p1 not_joined"), sent) }
    }

    @Test
    fun 통화가_실패하면_까닭을_띄운다() {
        pickedUp()
        rule.runOnIdle { transport.onEvent(TransportEvent.Disconnected) }
        rule.onNodeWithText("통화가 끝났어요").assertExists()
        changed("failed")
        rule.onNodeWithText("통화를 연결하지 못했어요").assertExists()
    }

    private fun shade() = shadowOf(context.getSystemService(NotificationManager::class.java))

    private val ringPush = mapOf("type" to "phone", "phoneCallId" to "p1", "title" to "연습 전화")

    private fun notifier(resumed: Boolean) = PushNotifier(context, isForeground = { true }, phoneOnScreen = { resumed && phone.onScreen(it) })

    @Test
    fun 앱이_아직_전경이어도_받는_화면이_안_보이면_알린다() {
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        // 홈으로 가는 사이: 화면은 시작된 채지만 맨 앞이 아니다.
        ringing()
        assertTrue(notifier(resumed = false).handle(ringPush))
        assertNotNull(shade().getNotification("p1", PushNotifier.PHONE_ID))
    }

    @Test
    fun 받는_화면이_보이면_알리지_않고_두고_나가면_알린다() {
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        ringing()
        assertFalse(notifier(resumed = true).handle(ringPush))
        assertNull(shade().getNotification("p1", PushNotifier.PHONE_ID))
        rule.runOnIdle { notifier(resumed = false).notifyRinging(phone.ringingId!!, phone.ringingLabel!!) }
        val left = shade().getNotification("p1", PushNotifier.PHONE_ID)
        assertEquals("한식당 역할로 받아 주세요", left.extras.getString("android.text"))
    }

    @Test
    fun 걸려_온_알림이_남은_채_끝나면_결과_알림이_같은_칸을_덮는다() {
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        ringing()
        val away = notifier(resumed = false)
        assertTrue(away.handle(ringPush + ("body" to "한식당 역할로 받아 주세요")))
        assertTrue(away.handle(ringPush + ("body" to "한식당 · 응답 없음")))
        assertEquals(1, shade().size())
        assertEquals("한식당 · 응답 없음", shade().getNotification("p1", PushNotifier.PHONE_ID).extras.getString("android.text"))
    }

    /** 앱이 꺼져 있어도 걸려 온 알림은 울리는 시간이 지나면 사라지고, 같은 칸을 덮은 결과 알림은 남는다. */
    @Test
    fun 걸려_온_알림만_울리는_시간_동안_띄운다() {
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        ringing()
        val away = notifier(resumed = false)
        fun timeout() = shade().getNotification("p1", PushNotifier.PHONE_ID).timeoutAfter
        away.handle(ringPush + ("ringing" to "1"))
        assertEquals(60_000L, timeout())
        away.handle(ringPush + ("body" to "한식당 · 응답 없음"))
        assertEquals(7 * 24 * 60 * 60 * 1_000L, timeout())
        rule.runOnIdle { away.notifyRinging("p1", "한식당") }
        assertEquals(60_000L, timeout())
    }

    @Test
    fun 거절한_뒤의_결과_알림은_전경이어도_띄운다() {
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        ringing()
        rule.onNodeWithText("거절").performClick()
        rule.waitForIdle()
        assertTrue(notifier(resumed = true).handle(ringPush))
    }

    @Test
    fun 통화_중에_방금_한_말이_보인다() {
        pickedUp()
        rule.runOnIdle { transport.onEvent(TransportEvent.AgentJoined) }
        lines += PhoneLine(1, "pickle", "안녕하세요, 연습 전화예요")
        rule.runOnIdle { events.tryEmit(ServerEvent.Proactive(1, "phone.line", buildJsonObject { put("phoneCallId", "p1"); put("seq", 1) })) }
        rule.onNodeWithText("안녕하세요, 연습 전화예요").assertExists()
        // 실제 소켓 글자도 앱에 닿는 사건으로 읽힌다(모르는 type 은 버려진다).
        assertTrue(parseServerEvent("""{"type":"phone.line","id":2,"payload":{"phoneCallId":"p1","seq":2}}""") is ServerEvent.Proactive)
        lines += PhoneLine(2, "other", "네 말씀하세요")
        rule.runOnIdle { events.tryEmit(ServerEvent.Proactive(2, "phone.line", buildJsonObject { put("phoneCallId", "p1"); put("seq", 2) })) }
        rule.onNodeWithText("네 말씀하세요").assertExists()
        rule.onNodeWithText("안녕하세요, 연습 전화예요").assertDoesNotExist()
    }

    @Test
    fun 알림은_제목이_연습_전화이고_누르면_그_전화를_연다() {
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        AppForeground.reset()
        val data = mapOf("type" to "phone", "phoneCallId" to "p1", "title" to "연습 전화")
        assertTrue(PushNotifier(context).handle(data))
        val nm = shadowOf(context.getSystemService(NotificationManager::class.java))
        val posted = nm.getNotification("p1", PushNotifier.PHONE_ID)
        assertEquals("연습 전화", posted.extras.getString("android.title"))
        // 옛 서버의 알림에는 본문이 없다.
        assertNull(posted.extras.getString("android.text"))
        assertTrue(PushNotifier(context).handle(data + ("body" to "치과 · 거절됨")))
        assertEquals("치과 · 거절됨", nm.getNotification("p1", PushNotifier.PHONE_ID).extras.getString("android.text"))
        val intent = shadowOf(posted.contentIntent).savedIntent
        assertEquals(PushNotifier.ACTION_OPEN_PHONE, intent.action)
        assertEquals("p1", intent.getStringExtra(PushNotifier.EXTRA_PHONE_CALL_ID))
    }
}

/** 허락 카드. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PhoneCallCardTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val server = FakeServer()
    private val harness = Harness(server)
    private val proactive = ProactiveServer(harness.api, harness.sessions, MutableSharedFlow<ServerEvent.Proactive>())

    @org.junit.After
    fun down() = server.shutdown()

    private fun show(status: String, statusText: String? = null, file: String = "phone-call-card-2") {
        harness.store.save(StoredSession("access", "refresh", "u1"))
        val bundle = parseBundle(java.io.File(System.getProperty("pickle.fixtures"), "bundles/$file.bundle.json").readText())!!
        val state = buildJsonObject {
            put("actionId", "a1"); put("version", 0); put("title", "연습 전화를 걸까요?"); put("body", "실제로 전화가 가지 않아요. 내 앱에서 내가 받아요")
            putJsonArray("rows") { addJsonObject { put("label", "상대"); put("value", "한식당") } }
            put("approveLabel", "연습 전화 걸기"); put("status", status); put("statusText", statusText)
        }.toValue()
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive)) {
                    proactiveCardFor("phone-call-card")!!(ProactiveCard(bundle, state, "2026-01-01T00:00:00.000Z") { true })
                }
            }
        }
    }

    private fun tap(text: String, path: String) {
        rule.onNodeWithText(text).performClick()
        rule.waitUntil(5_000) {
            rule.waitForIdle()
            server.count(path) == 1
        }
    }

    private fun top(text: String) = rule.onNodeWithText(text).fetchSemanticsNode().boundsInRoot.top

    @Test
    fun 카드에_머리띠와_내용이_보이고_걸기를_승인한다() {
        server.on("POST", "/v1/actions/a1/approve", "", 204)
        show("open")
        rule.onNodeWithText("허락이 필요해요").assertExists()
        rule.onNodeWithText("연습 전화를 걸까요?").assertExists()
        rule.onNodeWithText("한식당").assertExists()
        assertTrue(top("연습 전화 걸기") < top("걸지 않기"))
        tap("연습 전화 걸기", "/v1/actions/a1/approve")
    }

    @Test
    fun 걸지_않기를_누르면_거절한다() {
        server.on("POST", "/v1/actions/a1/dismiss", "", 204)
        show("open")
        tap("걸지 않기", "/v1/actions/a1/dismiss")
    }

    @Test
    fun 실패한_카드는_머리띠와_버튼_없이_결과만_보인다() {
        show("failed", "오늘 걸 수 있는 횟수를 다 썼어요")
        rule.onNodeWithText("오늘 걸 수 있는 횟수를 다 썼어요").assertExists()
        rule.onNodeWithText("허락이 필요해요").assertDoesNotExist()
        rule.onNodeWithText("연습 전화 걸기").assertDoesNotExist()
    }

    @Test
    fun 이미_올라온_옛_판_카드도_거절한다() {
        server.on("POST", "/v1/actions/a1/dismiss", "", 204)
        show("open", file = "phone-call-card")
        tap("취소", "/v1/actions/a1/dismiss")
    }
}

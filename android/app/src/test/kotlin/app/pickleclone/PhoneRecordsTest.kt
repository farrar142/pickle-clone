package app.pickleclone

import androidx.compose.ui.test.performScrollTo
import app.pickleclone.ui.PermissionUi
import app.pickleclone.ui.NotificationSetting
import app.pickleclone.ui.MyTab
import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.test.core.app.ApplicationProvider
import app.pickleclone.call.CallBackend
import app.pickleclone.call.CallController
import app.pickleclone.call.CallForeground
import app.pickleclone.call.PhoneBackend
import app.pickleclone.call.PhoneCallController
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.interpreter.toValue
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.CallAvailability
import app.pickleclone.protocol.CallJoin
import app.pickleclone.protocol.CardSnapshot
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.PeerErrand
import app.pickleclone.protocol.PeerInboxItem
import app.pickleclone.protocol.PeerTalk
import app.pickleclone.protocol.PhoneCall
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.StoredSession
import app.pickleclone.push.AppForeground
import app.pickleclone.push.PushNotifier
import app.pickleclone.ui.LocalNotifier
import app.pickleclone.ui.call.CallEntry
import app.pickleclone.ui.call.LocalCall
import app.pickleclone.ui.call.PhoneHost
import app.pickleclone.ui.call.PhoneQuestion
import app.pickleclone.ui.call.PhoneRecordLink
import app.pickleclone.ui.call.openPhoneQuestions
import app.pickleclone.ui.peer.ContactsTab
import app.pickleclone.ui.peer.ContactsUi
import app.pickleclone.ui.peer.LocalContacts
import app.pickleclone.ui.peer.PeerInboxScreen
import app.pickleclone.ui.peer.PeerTalkHost
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveCard
import app.pickleclone.ui.proactive.ProactiveUi
import app.pickleclone.ui.proactive.proactiveCardFor
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.tab_contacts
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 「추가 대화」의 전화 줄·전화 기록·주인 질문 카드(가짜 서버). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class PhoneRecordsTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val server = FakeServer()
    private val harness = Harness(server).also { it.store.save(StoredSession("access", "refresh", "u1")) }
    private val events = MutableSharedFlow<ServerEvent.Proactive>(extraBufferCapacity = 4)
    private val proactive = ProactiveServer(harness.api, harness.sessions, events)

    private var requests = emptyList<PeerInboxItem>()

    private val talk = object : PeerTalk {
        override val changes = MutableSharedFlow<String?>()

        override suspend fun errand(id: String) = ApiResult.Ok(PeerErrand(id, state = "active", contactName = "민수"))

        override suspend fun cancelErrand(id: String) = ApiResult.Ok(Unit)

        override suspend fun answerProposal(id: String, version: Int, approve: Boolean, text: String?) = ApiResult.Ok(Unit)

        override suspend fun cancelProposal(id: String) = ApiResult.Ok(Unit)

        override suspend fun answerQuestion(id: String, text: String?) = ApiResult.Ok(Unit)

        override suspend fun inbox() = ApiResult.Ok(requests)

        override suspend fun addFromInbox(errandId: String) = ApiResult.Ok(Unit)

        override suspend fun blockFromInbox(errandId: String) = ApiResult.Ok(Unit)
    }

    @org.junit.After
    fun down() = server.shutdown()

    private val noForeground = object : CallForeground {
        override fun start(pickleName: String) = Unit

        override fun stop() = Unit
    }

    private fun entry(enabled: Boolean) = CallEntry(
        CallController(
            CoroutineScope(Dispatchers.Unconfined),
            object : CallBackend {
                override suspend fun create(): ApiResult<CallJoin> = ApiResult.Failure(404, null)

                override suspend fun end(callId: String, reason: String) = Unit
            },
            { error("쓰지 않는다") },
            noForeground,
            MutableSharedFlow(),
            { 0L },
        ),
    ) { CallAvailability(enabled, null) }

    private fun inbox(callsOn: Boolean = true) = rule.setContent {
        PickleTheme {
            CompositionLocalProvider(
                LocalProactive provides ProactiveUi(server = proactive),
                LocalCall provides entry(callsOn),
                LocalNotifier provides PushNotifier(LocalContext.current),
            ) {
                PeerInboxScreen(talk) {}
            }
        }
    }

    private fun call(status: String, title: String? = null, archived: Boolean = false) =
        """{"id":"p1","label":"한식당","title":${title?.let { "\"$it\"" }},"purpose":"예약","status":"$status","practice":true,"archived":$archived,"createdAt":"2026-01-01T03:00:00.000Z"}"""

    private fun serve(status: String, title: String? = null, lines: String = "") {
        server.on("GET", "/v1/phone-calls", """{"phoneCalls":[${call(status, title)}]}""")
        server.on("GET", "/v1/phone-calls/p1", """{"phoneCall":${call(status, title)},"lines":[$lines]}""")
    }

    private fun await(text: String) = rule.waitUntil(5_000) {
        rule.waitForIdle()
        rule.onAllNodes(androidx.compose.ui.test.hasText(text, substring = true)).fetchSemanticsNodes().isNotEmpty()
    }

    private fun awaitRequest(method: String, path: String) = rule.waitUntil(5_000) {
        rule.waitForIdle()
        server.requests.any { it.method == method && it.path == path }
    }

    private fun body(method: String, path: String) = server.requests.last { it.method == method && it.path == path }.body.clone().readUtf8()

    @Test
    fun 통화가_꺼져_있으면_지금_화면_그대로다() {
        inbox(callsOn = false)
        await("새로 온 대화가 없어요")
        assertEquals(0, server.count("/v1/phone-calls"))
    }

    @Test
    fun 전화도_없으면_아직_대화가_없어요() {
        server.on("GET", "/v1/phone-calls", """{"phoneCalls":[]}""")
        inbox()
        await("아직 대화가 없어요")
    }

    @Test
    fun 줄과_기록에_연습_표시가_이름을_바꿔도_남는다() {
        serve("completed", lines = """{"seq":1,"speaker":"pickle","text":"안녕하세요","createdAt":"2026-01-01T03:00:00.000Z"}""")
        server.on("PATCH", "/v1/phone-calls/p1", call("completed", "저녁 예약"))
        inbox()
        await("한식당")
        rule.onNodeWithText("연습").assertExists()
        rule.onNodeWithText("통화 종료", substring = true).assertExists()
        rule.onNodeWithText("한식당").performClick()
        await("안녕하세요")
        rule.onNodeWithText("연습 전화").assertExists()
        rule.onNodeWithText("끊기").assertDoesNotExist()
        rule.onNodeWithText("이름 바꾸기").performClick()
        rule.onNode(hasSetTextAction()).performTextReplacement("저녁 예약")
        serve("completed", "저녁 예약")
        rule.onNodeWithText("저장").performClick()
        await("저녁 예약")
        assertEquals("""{"title":"저녁 예약"}""", body("PATCH", "/v1/phone-calls/p1"))
        rule.onNodeWithText("연습 전화").assertExists()
    }

    @Test
    fun 목록은_결과가_있으면_통화_종료_대신_보이고_실제_전화에는_표시를_붙이지_않는다() {
        val done = """{"id":"p1","label":"한식당","status":"completed","practice":false,"createdAt":"2026-01-01T03:00:00.000Z","resultLabel":"예약했어요"}"""
        val plain = """{"id":"p2","label":"바른치과","status":"completed","practice":false,"createdAt":"2026-01-01T02:00:00.000Z","resultLabel":null}"""
        server.on("GET", "/v1/phone-calls", """{"phoneCalls":[$done,$plain]}""")
        inbox()
        await("바른치과")
        rule.onNodeWithText("예약했어요", substring = true).assertExists()
        rule.onAllNodes(androidx.compose.ui.test.hasText("통화 종료", substring = true)).assertCountEquals(1)
        rule.onNodeWithText("실제").assertDoesNotExist()
    }

    @Test
    fun 통화_중에는_말이_실시간으로_붙고_끊을_수_있고_지울_수_없다() {
        serve("active")
        server.on("POST", "/v1/phone-calls/p1/end", "", 204)
        inbox()
        await("한식당")
        rule.onNodeWithText("한식당").performClick()
        await("주고받은 말이 없어요")
        rule.onNodeWithText("삭제").assertDoesNotExist()
        serve("active", lines = """{"seq":1,"speaker":"other","text":"네 말씀하세요","createdAt":"2026-01-01T03:00:00.000Z"}""")
        rule.runOnIdle { events.tryEmit(ServerEvent.Proactive(1, "phone.line", buildJsonObject { put("phoneCallId", "p1"); put("seq", 1) })) }
        await("네 말씀하세요")
        rule.onNodeWithText("끊기").performClick()
        awaitRequest("POST", "/v1/phone-calls/p1/end")
    }

    @Test
    fun 넣어두고_확인한_뒤_지운다() {
        serve("no_answer")
        server.on("PATCH", "/v1/phone-calls/p1", call("no_answer", archived = true))
        server.on("DELETE", "/v1/phone-calls/p1", "", 204)
        inbox()
        await("한식당")
        rule.onNodeWithText("한식당").performClick()
        await("숨기기")
        server.on("GET", "/v1/phone-calls/p1", """{"phoneCall":${call("no_answer", archived = true)},"lines":[]}""")
        rule.onNodeWithText("숨기기").performClick()
        // 요청이 끝나기 전에는 단추가 잠겨 있다. 다시 읽은 기록이 보일 때까지 기다린다.
        await("목록에 다시 넣기")
        assertEquals("""{"archived":true}""", body("PATCH", "/v1/phone-calls/p1"))
        rule.onNodeWithText("삭제").performClick()
        rule.onNodeWithText("한식당 전화 기록을 삭제할까요?").assertExists()
        server.on("GET", "/v1/phone-calls", """{"phoneCalls":[]}""")
        rule.onAllNodes(androidx.compose.ui.test.hasText("삭제"))[1].performClick()
        await("아직 대화가 없어요")
        awaitRequest("DELETE", "/v1/phone-calls/p1")
    }

    private val questionState = buildJsonObject {
        put("phoneCallId", "p1"); put("questionId", "q1"); put("question", "창가 자리로 드릴까요?"); put("status", "open"); put("doneText", null as String?)
    }

    @Test
    fun 채팅의_질문_카드에서_답한다() {
        server.on("POST", "/v1/phone-calls/p1/answer", "", 204)
        val bundle = parseBundle(java.io.File(System.getProperty("pickle.fixtures"), "bundles/phone-question-card.bundle.json").readText())!!
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive)) {
                    proactiveCardFor("phone-question-card")!!(ProactiveCard(bundle, questionState.toValue(), "2026-01-01T00:00:00.000Z") { true })
                }
            }
        }
        rule.onNodeWithText("연습 전화").assertExists()
        rule.onNodeWithText("통화 상황").assertExists()
        rule.onNodeWithText("창가 자리로 드릴까요?").assertExists()
        rule.onNodeWithText("보내기").assertIsNotEnabled()
        rule.onNode(hasSetTextAction()).performTextInput("네 좋아요")
        rule.onNodeWithText("보내기").performClick()
        awaitRequest("POST", "/v1/phone-calls/p1/answer")
        assertEquals("""{"questionId":"q1","text":"네 좋아요"}""", body("POST", "/v1/phone-calls/p1/answer"))
        rule.onNodeWithText("보내기").assertIsNotEnabled()
    }

    @Test
    fun 열린_질문만_받는_화면으로_간다() {
        val answered = Json.parseToJsonElement("""{"phoneCallId":"p1","questionId":"q0","question":"?","status":"answered"}""").jsonObject
        assertEquals(
            listOf(PhoneQuestion("p1", "q1", "창가 자리로 드릴까요?")),
            openPhoneQuestions(listOf(CardSnapshot(answered, 1), CardSnapshot(questionState, 1))),
        )
    }

    @Test
    fun 결과_말풍선의_대화_보기가_그_기록을_연다() {
        serve("completed")
        val item = ChatItem("m:m1", "m1", null, "pickle", "text", Json.parseToJsonElement("""{"text":"연습 전화 · 한식당 · 통화 종료","fromCall":"p1"}""").jsonObject, 1)
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive)) {
                    PeerTalkHost(talk) { PhoneRecordLink(item) }
                }
            }
        }
        rule.onNodeWithText("대화 보기").performClick()
        await("주고받은 말이 없어요")
        rule.onNodeWithText("연습 전화").assertExists()
    }

    @Test
    fun 결과_알림을_누르면_받는_화면_대신_그_기록을_연다() {
        serve("no_answer")
        val phone = PhoneCallController(
            CoroutineScope(Dispatchers.Unconfined),
            object : PhoneBackend {
                override suspend fun list() = ApiResult.Ok(emptyList<PhoneCall>())

                override suspend fun get(id: String) = ApiResult.Ok(PhoneCall(id, "한식당", "no_answer"))

                override suspend fun lines(id: String) = ApiResult.Ok(emptyList<app.pickleclone.protocol.PhoneLine>())

                override suspend fun pickUp(id: String): ApiResult<CallJoin> = error("쓰지 않는다")

                override suspend fun decline(id: String) = ApiResult.Ok(Unit)

                override suspend fun end(id: String, notJoined: Boolean) = ApiResult.Ok(Unit)

                override suspend fun script(id: String, script: String) = ApiResult.Ok(Unit)
            },
            { error("쓰지 않는다") },
            noForeground,
            MutableSharedFlow(),
            { "연습 전화" },
        )
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive)) {
                    PeerTalkHost(talk, phoneRecord = phone.record.collectAsState().value, onPhoneRecordShown = phone::recordShown) {}
                    PhoneHost(phone)
                }
            }
        }
        rule.runOnIdle { phone.open("p1", tapped = true) }
        await("주고받은 말이 없어요")
        rule.onNodeWithText("응답 없음").assertExists()
        rule.onNodeWithText("이미 끝난 전화예요").assertDoesNotExist()
        rule.runOnIdle { assertNull(phone.record.value) }
    }

    @Test
    fun 연락처의_추가_대화_건수는_아직_안_본_요청과_전화_기록만_센다() {
        requests = listOf(PeerInboxItem("e1", "지수", "안녕"))
        server.on("GET", "/v1/phone-calls/p1", """{"phoneCall":${call("completed")},"lines":[]}""")
        server.on(
            "GET",
            "/v1/phone-calls",
            """{"phoneCalls":[${call("completed")},${call("completed", archived = true).replace("\"p1\"", "\"p2\"")}]}""",
        )
        val ui = ContactsUi(FakeContacts(), "https://pickle.example.test", onContactLinkShown = {})
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive), LocalCall provides entry(true), LocalContacts provides ui) {
                    PeerTalkHost(talk) { ContactsTab(Res.string.tab_contacts) }
                }
            }
        }
        await("2")
        rule.onNodeWithText("새 요청·전화 기록").performClick()
        await("한식당")
        rule.onNodeWithText("한식당").performClick()
        await("주고받은 말이 없어요")
        // 기록 → 목록 → 연락처.
        rule.onNodeWithContentDescription("뒤로").performClick()
        await("한식당")
        rule.onNodeWithContentDescription("뒤로").performClick()
        await("새 요청·전화 기록")
        rule.onNodeWithText("0").assertDoesNotExist()
        rule.onNodeWithText("2").assertDoesNotExist()
    }

    @Test
    fun 나의_피클_메뉴에서_전화_기록을_바로_연다() {
        server.on("GET", "/v1/phone-calls", """{"phoneCalls":[${call("completed")}]}""")
        server.on("GET", "/v1/phone-calls/p1", """{"phoneCall":${call("completed")},"lines":[]}""")
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive), LocalCall provides entry(true)) {
                    MyTab({}, { emptyList() }, NotificationSetting(), "콩이", PermissionUi(), onTalk = {})
                }
            }
        }
        await("전화 기록")
        rule.onNodeWithText("전화 기록").performScrollTo().performClick()
        await("한식당")
        rule.onNodeWithText("한식당").performClick()
        await("주고받은 말이 없어요")
        rule.onNodeWithContentDescription("뒤로").performClick()
        await("한식당")
    }

    @Test
    fun 기록의_시각은_건_시각이다() {
        server.on("GET", "/v1/phone-calls", """{"phoneCalls":[${call("completed").dropLast(1)},"calledAt":"2026-02-03T03:00:00.000Z"}]}""")
        inbox()
        await("2월 3일")
    }

    @Test
    fun 끝난_기록을_보면_그_전화의_알림을_거두고_늦은_푸시도_띄우지_않는다() {
        val context = ApplicationProvider.getApplicationContext<android.app.Application>()
        org.robolectric.Shadows.shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        AppForeground.reset()
        val push = mapOf("type" to "phone", "phoneCallId" to "p1", "title" to "연습 전화", "body" to "한식당 · 거절됨")
        val manager = context.getSystemService(android.app.NotificationManager::class.java)
        PushNotifier(context).handle(push)
        server.on("GET", "/v1/phone-calls", """{"phoneCalls":[${call("declined")}]}""")
        server.on("GET", "/v1/phone-calls/p1", """{"phoneCall":${call("declined")},"lines":[]}""")
        inbox()
        await("한식당")
        rule.onNodeWithText("한식당").performClick()
        rule.waitUntil(5_000) { manager.activeNotifications.isEmpty() }
        assertEquals(false, PushNotifier(context).handle(push))
        AppForeground.reset()
    }
}

package app.pickleclone

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.dp
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.KNOWN_TYPES
import app.pickleclone.interpreter.ResolvedNode
import app.pickleclone.interpreter.Value
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.interpreter.resolveBundle
import app.pickleclone.interpreter.toValue
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.StoredSession
import app.pickleclone.push.PushNotifier
import app.pickleclone.ui.LocalNotifier
import app.pickleclone.ui.MyTab
import app.pickleclone.ui.NotificationSetting
import app.pickleclone.ui.PermissionUi
import app.pickleclone.ui.call.PhoneRecordScreen
import app.pickleclone.ui.call.LocalOpenPhoneRecord
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveCard
import app.pickleclone.ui.proactive.ProactiveUi
import app.pickleclone.ui.proactive.proactiveCardFor
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/** 실제 전화의 확인 카드·기록·「내 전화번호」(명세 14 §6.4·§17·§18.2). 그림은 폴더를 줄 때만 남긴다. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "+w360dp-h800dp-xhdpi")
class PhoneRealTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val server = FakeServer()
    private val harness = Harness(server).also { it.store.save(StoredSession("access", "refresh", "u1")) }
    private val proactive = ProactiveServer(harness.api, harness.sessions, MutableSharedFlow<ServerEvent.Proactive>(extraBufferCapacity = 4))

    @After
    fun down() = server.shutdown()

    private val bundle = parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/phone-call-card-3.bundle.json").readText())!!
    private val state = Json.parseToJsonElement(
        """{"actionId":"a1","version":0,"title":"전화 걸기","name":"바른치과","number":"02-1234-5678","sourceTitle":"바른치과 안내","sourceUrl":"https://example.com/dental",
        "rows":[{"label":"용건","value":"예약 · 검진"},{"label":"확정해도 되는 것","value":"3월 7일 (토) 오후 3시 · 2명"},{"label":"알려 줄 것","value":"이름"}],
        "warning":null,"when":"now","approveLabel":"걸기","status":"open","statusText":null,"shareDefault":false,"shareHint":"꺼 두면 가게가 연락할 수 없어요"}""",
    ).jsonObject.toValue()

    private fun show(content: @Composable () -> Unit) = rule.setContent {
        PickleTheme {
            CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive), LocalNotifier provides PushNotifier(LocalContext.current)) {
                Surface(Modifier.fillMaxSize()) { content() }
            }
        }
    }

    private fun card(state: Value = this.state) = show {
        androidx.compose.foundation.layout.Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) {
            proactiveCardFor("phone-call-card")!!(ProactiveCard(bundle, state, "2026-03-02T05:00:00.000Z") { true })
        }
    }

    private fun await(text: String) = rule.waitUntil(5_000) {
        rule.waitForIdle()
        rule.onAllNodes(hasText(text, substring = true)).fetchSemanticsNodes().isNotEmpty()
    }

    private fun awaitRequest(method: String, path: String) = rule.waitUntil(5_000) {
        rule.waitForIdle()
        server.requests.any { it.method == method && it.path == path }
    }

    private fun body(method: String, path: String) = server.requests.last { it.method == method && it.path == path }.body.clone().readUtf8()

    private fun shot(name: String) {
        val dir = System.getProperty("pickle.screenshotDir").orEmpty()
        if (dir.isEmpty()) return
        rule.waitForIdle()
        val view = rule.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(dir).mkdirs()
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun texts(node: ResolvedNode): List<Pair<String, String>> =
        listOf(node.type to (node.props["text"]?.let { (it as? Value.Str)?.v } ?: "")) + node.children.orEmpty().flatMap(::texts)

    @Test
    fun 지난_앱은_버튼_없이_업데이트_안내만_보인다() {
        val old = texts(resolveBundle(bundle, state, "2026-03-02T05:00:00.000Z", KNOWN_TYPES - "RealPhoneActions" - "Switch")!!)
        assertEquals(emptyList<Pair<String, String>>(), old.filter { it.first == "Button" || it.first == "Switch" })
        assertEquals(1, old.count { it.second == "앱을 업데이트하면 걸 수 있어요" })
    }

    @Test
    fun 누르면_카드_판과_내_번호_선택과_때를_함께_보낸다() {
        server.on("POST", "/v1/actions/a1/approve", "{}")
        card()
        await("02-1234-5678")
        shot("phone-real-card")
        rule.onNodeWithText("걸기").performScrollTo().performClick()
        awaitRequest("POST", "/v1/actions/a1/approve")
        // 「걸기」를 누를 때 알림 권한을 묻고, 답을 기다리지 않고 건다.
        assertEquals(
            listOf(android.Manifest.permission.POST_NOTIFICATIONS),
            org.robolectric.Shadows.shadowOf(rule.activity).lastRequestedPermission?.requestedPermissions?.toList(),
        )
        assertEquals("""{"version":0,"cardVersion":3,"shareNumber":false,"when":"now"}""", body("POST", "/v1/actions/a1/approve"))
    }

    @Test
    fun 번호를_알려_주려면_그_자리에서_저장해야_걸_수_있다() {
        server.on("GET", "/v1/me/phone", """{"number":null}""")
        server.on("PUT", "/v1/me/phone", """{"number":"010-1234-5678"}""")
        server.on("POST", "/v1/actions/a1/approve", "{}")
        card()
        await("꺼 두면 가게가 연락할 수 없어요")
        rule.onNodeWithText("내 번호를 알려 줘도 돼요").performScrollTo().performClick()
        await("저장")
        rule.onNodeWithText("꺼 두면 가게가 연락할 수 없어요").assertDoesNotExist()
        rule.onNodeWithText("걸기").assertIsNotEnabled()
        rule.onNodeWithText("번호를 저장하면 걸 수 있어요").assertExists()
        rule.onNode(hasSetTextAction()).performScrollTo().performTextInput("01012345678")
        shot("phone-real-card-number-input")
        rule.onNodeWithText("저장").performScrollTo().performClick()
        await("010-1234-5678")
        shot("phone-real-card-shared")
        rule.onNodeWithText("번호를 저장하면 걸 수 있어요").assertDoesNotExist()
        rule.onNodeWithText("걸기").performScrollTo().performClick()
        awaitRequest("POST", "/v1/actions/a1/approve")
        assertEquals("""{"version":0,"cardVersion":3,"shareNumber":true,"when":"now","myNumber":"010-1234-5678"}""", body("POST", "/v1/actions/a1/approve"))
    }

    /** 저장한 번호가 있는 카드에서 「내 번호를 알려 줘도 돼요」를 켠다. */
    private fun sharing(number: String = "010-1234-5678") {
        server.on("GET", "/v1/me/phone", """{"number":"$number"}""")
        server.on("POST", "/v1/actions/a1/approve", "{}")
        card()
        rule.onNodeWithText("내 번호를 알려 줘도 돼요").performScrollTo().performClick()
        await(number)
    }

    @Test
    fun 저장한_번호를_카드에서_고치면_새_번호가_보이고_그_번호로_건다() {
        server.on("PUT", "/v1/me/phone", """{"number":"010-9999-8888"}""")
        sharing()
        shot("phone-real-card-saved")
        rule.onNodeWithText("수정").performScrollTo().performClick()
        // 지금 번호가 채워진 입력칸이 열리고, 고치는 동안에는 걸지 않는다.
        rule.onNode(hasSetTextAction()).assertTextContains("010-1234-5678")
        rule.onNodeWithText("걸기").assertIsNotEnabled()
        rule.onNode(hasSetTextAction()).performScrollTo().performTextReplacement("01099998888")
        shot("phone-real-card-number-edit")
        rule.onNodeWithText("저장").performScrollTo().performClick()
        await("010-9999-8888")
        rule.onNode(hasSetTextAction()).assertDoesNotExist()
        rule.onNodeWithText("걸기").performScrollTo().performClick()
        awaitRequest("POST", "/v1/actions/a1/approve")
        assertEquals("""{"version":0,"cardVersion":3,"shareNumber":true,"when":"now","myNumber":"010-9999-8888"}""", body("POST", "/v1/actions/a1/approve"))
    }

    @Test
    fun 번호_수정을_취소하면_저장한_번호가_그대로다() {
        sharing()
        rule.onNodeWithText("수정").performScrollTo().performClick()
        rule.onNode(hasSetTextAction()).performScrollTo().performTextReplacement("01099998888")
        rule.onNodeWithText("취소").performScrollTo().performClick()
        rule.onNode(hasSetTextAction()).assertDoesNotExist()
        rule.onNodeWithText("010-1234-5678").assertExists()
        rule.onNodeWithText("걸기").assertIsEnabled()
        assertEquals(0, server.requests.count { it.method == "PUT" })
    }

    @Test
    fun 다른_곳에서_번호가_바뀌었으면_까닭을_보이고_새_번호를_읽는다() {
        sharing()
        server.on("GET", "/v1/me/phone", """{"number":"010-9999-8888"}""")
        server.on("POST", "/v1/actions/a1/approve", """{"error":{"code":"phone_number_changed","message":"내 전화번호가 바뀌었어요. 다시 확인해 주세요."}}""", 409)
        rule.onNodeWithText("걸기").performScrollTo().performClick()
        await("010-9999-8888")
        rule.onNodeWithText("내 전화번호가 바뀌었어요. 다시 확인해 주세요.").assertExists()
        rule.onNodeWithText("걸지 못했어요.").assertDoesNotExist()
    }

    private val night = Value.Obj((state as Value.Obj).fields + mapOf("when" to Value.Str("morning"), "approveLabel" to Value.Str("아침 8시에 걸기")))

    private fun nightCard() {
        server.on("POST", "/v1/actions/a1/approve", "{}")
        card(night)
        rule.onNodeWithText("지금은 밤이에요").assertExists()
        rule.onNodeWithText("아침 8시에 걸기").assertExists()
        rule.onNodeWithText("안 걸기").assertExists()
    }

    private fun nightPress(label: String, wanted: String) {
        rule.onNodeWithText(label).performScrollTo().assertIsDisplayed().performClick()
        awaitRequest("POST", "/v1/actions/a1/approve")
        assertEquals("""{"version":0,"cardVersion":3,"shareNumber":false,"when":"$wanted"}""", body("POST", "/v1/actions/a1/approve"))
    }

    @Test
    fun 밤_카드의_지금_걸기는_바로_걸겠다고_보낸다() {
        nightCard()
        shot("phone-real-card-night")
        nightPress("지금 걸기", "nightNow")
    }

    @Test
    @Config(qualifiers = "+w320dp-h640dp-xhdpi", fontScale = 2f)
    fun 큰_글씨의_밤_카드에서도_세_버튼을_누를_수_있다() {
        nightCard()
        rule.onNodeWithText("지금 걸기").performScrollTo()
        shot("phone-real-card-night-large")
        nightPress("아침 8시에 걸기", "morning")
    }

    @Test
    fun 새_버튼을_모르는_앱의_밤_카드에는_아침과_안_걸기만_있다() {
        val old = texts(resolveBundle(bundle, night, "2026-03-02T05:00:00.000Z", KNOWN_TYPES - "NightCallButton")!!)
        assertEquals(listOf("아침 8시에 걸기", "안 걸기"), old.filter { it.first == "Button" || it.first == "NightCallButton" }.map { it.second })
    }

    @Test
    fun 한도에_막히면_까닭을_버튼_옆에_한_번만_보인다() {
        server.on("POST", "/v1/actions/a1/approve", """{"error":{"code":"phone_refused","message":"오늘 걸 수 있는 전화를 다 썼어요."}}""", 409)
        card()
        rule.onNodeWithText("걸기").performScrollTo().performClick()
        await("오늘 걸 수 있는 전화를 다 썼어요.")
        rule.onNodeWithText("걸지 못했어요.").assertDoesNotExist()
        shot("phone-real-card-refused")
    }

    @Test
    fun 실제_전화의_질문은_남은_시간과_그렇게_해요를_보인다() {
        server.on("POST", "/v1/phone-calls/p1/answer", "", 204)
        val bundle = parseBundle(File(System.getProperty("pickle.fixtures"), "bundles/phone-question-card-2.bundle.json").readText())!!
        val state = Json.parseToJsonElement(
            """{"phoneCallId":"p1","questionId":"q1","question":"4시는 어떠세요?\n그렇게 해요: 3월 7일 오후 4시 · 2명","status":"open","doneText":null,"name":"바른치과","answerBy":"2026-01-01T00:00:30.000Z","agree":true}""",
        ).jsonObject.toValue()
        var now by mutableStateOf("2026-01-01T00:00:07.600Z")
        show { proactiveCardFor("phone-question-card")!!(ProactiveCard(bundle, state, now) { true }) }
        rule.onNodeWithText("바른치과 · 전화 대행").assertExists()
        rule.onNodeWithText("남은 23초").assertExists()
        rule.onNodeWithText("4시는 어떠세요?").assertExists()
        rule.onNodeWithText("그렇게 해요: 3월 7일 오후 4시 · 2명").assertExists()
        shot("phone-real-question")
        now = "2026-01-01T00:00:31.000Z"
        rule.onNodeWithText("답하면 다시 걸 수 있어요").assertExists()
        shot("phone-real-question-late")
        rule.onNodeWithText("그렇게 해요").performClick()
        awaitRequest("POST", "/v1/phone-calls/p1/answer")
        assertEquals("""{"questionId":"q1","text":"그렇게 해요"}""", body("POST", "/v1/phone-calls/p1/answer"))
    }

    @Test
    fun 걸기를_누른_카드는_통화_진행을_보이고_거기서_끊는다() {
        val said = listOf("pickle" to "안녕하세요", "other" to "네 치과입니다", "pickle" to "예약하려고요", "other" to "몇 시요")
            .mapIndexed { i, (who, text) -> """{"seq":${i + 1},"speaker":"$who","text":"$text"}""" }.joinToString(",")
        fun detail(status: String, lines: String = "") = server.on("GET", "/v1/phone-calls/p1", """{"phoneCall":{"id":"p1","label":"바른치과","status":"$status","practice":false,"number":"02-1234-5678","calledAt":${if (status == "queued") "null" else "\"2026-03-02T05:00:01.000Z\""}},"lines":[$lines]}""")
        detail("queued")
        // 번호와 만든 때가 같은 통화가 있어도 카드에 전화 id 가 없으면 잇지 않는다.
        server.on("GET", "/v1/phone-calls", """{"phoneCalls":[{"id":"p1","label":"바른치과","status":"queued","practice":false,"number":"02-1234-5678","createdAt":"2026-03-02T05:00:00.010Z"}]}""")
        server.on("POST", "/v1/phone-calls/p1/end", "{}")
        val old = Value.Obj((state as Value.Obj).fields + mapOf("status" to Value.Str("done"), "statusText" to Value.Str("걸게요")))
        val approved = Value.Obj(old.fields + ("phoneCallId" to Value.Str("p1")))
        val events = MutableSharedFlow<ServerEvent.Proactive>(extraBufferCapacity = 4)
        var opened: String? = null
        show {
            CompositionLocalProvider(LocalProactive provides ProactiveUi(server = ProactiveServer(harness.api, harness.sessions, events)), LocalOpenPhoneRecord provides { opened = it }) {
                androidx.compose.foundation.layout.Column(Modifier.verticalScroll(rememberScrollState())) {
                    proactiveCardFor("phone-call-card")!!(ProactiveCard(bundle, approved, "2026-03-02T05:00:00.000Z") { true })
                    proactiveCardFor("phone-call-card")!!(ProactiveCard(bundle, old, "2026-03-02T05:00:00.000Z") { true })
                }
            }
        }
        fun change(status: String, shown: String) {
            detail(status)
            rule.runOnIdle { events.tryEmit(ServerEvent.Proactive(1, "phone.changed", buildJsonObject { put("phoneCallId", "p1") })) }
            await(shown)
        }
        await("대기 중")
        rule.onAllNodesWithText("취소").assertCountEquals(1)
        assertEquals(0, server.requests.count { it.path == "/v1/phone-calls" })
        change("dialing", "받기를 기다림")
        change("waiting_owner", "답 기다림")
        // 걸기 전에는 볼 대화가 없다.
        change("active", "통화 중")
        detail("active", said)
        rule.runOnIdle { events.tryEmit(ServerEvent.Proactive(2, "phone.line", buildJsonObject { put("phoneCallId", "p1") })) }
        await("몇 시요")
        // 카드에는 마지막 세 줄만 둔다.
        rule.onNodeWithText("안녕하세요", substring = true).assertDoesNotExist()
        rule.onNodeWithText("바른치과 · 네 치과입니다").assertExists()
        rule.onNodeWithText("내 피클 · 예약하려고요").assertExists()
        shot("phone-real-card-live")
        rule.onNodeWithText("대화 보기").performScrollTo().performClick()
        assertEquals("p1", opened)
        rule.onNodeWithText("끊기").performScrollTo().performClick()
        awaitRequest("POST", "/v1/phone-calls/p1/end")
        change("completed", "통화 종료")
        rule.onNodeWithText("끊기").assertDoesNotExist()
        // 끝난 뒤에는 말을 카드에 두지 않고 기록으로 가는 단추만 남긴다.
        rule.onNodeWithText("몇 시요", substring = true).assertDoesNotExist()
        rule.onNodeWithText("대화 보기").assertExists()
    }

    private fun record(status: String, extra: String = "", rows: String = "", lines: String = "", detail: String = "") {
        server.on(
            "GET", "/v1/phone-calls/p1",
            """{$detail"phoneCall":{"id":"p1","label":"바른치과","status":"$status","practice":false,"number":"02-1234-5678","source":{"kind":"user"},"createdAt":"2026-03-02T05:00:00.000Z"$extra},
            "rows":[{"label":"용건","value":"예약 · 검진"},{"label":"확정해도 되는 것","value":"2명"}$rows],"lines":[$lines]}""",
        )
        show { PhoneRecordScreen("p1") {} }
        await("02-1234-5678")
    }

    @Test
    fun 예약된_전화는_시각을_보이고_취소한다() {
        server.on("POST", "/v1/phone-calls/p1/end", "{}")
        record("scheduled", ""","scheduledAt":"2026-03-02T23:00:00.000Z"""")
        rule.onNodeWithText("전화 대행").assertExists()
        rule.onNodeWithText("예약됨").assertExists()
        rule.onNodeWithText("에 걸어요", substring = true).assertExists()
        rule.onNodeWithText("직접 적어 준 번호").assertExists()
        shot("phone-real-record-scheduled")
        rule.onNodeWithText("취소").performClick()
        awaitRequest("POST", "/v1/phone-calls/p1/end")
    }

    @Test
    fun 끝난_전화는_결과를_보이고_다시_걸기는_한_번만_카드를_올린다() {
        server.on("POST", "/v1/phone-calls/p1/redial", "{}")
        record("completed", rows = """,{"label":"결과","value":"예약했다고 답했어요"}""", lines = """{"seq":1,"speaker":"pickle","text":"안녕하세요","createdAt":"2026-03-02T05:00:00.000Z"}""")
        rule.onNodeWithText("예약했다고 답했어요").assertExists()
        shot("phone-real-record-completed")
        // 아래 단추는 한 줄이라 대화 자리를 덜 가린다.
        fun top(text: String) = rule.onNodeWithText(text).fetchSemanticsNode().positionInRoot.y
        assertEquals(top("다시 걸기"), top("삭제"), 1f)
        rule.onNodeWithText("다시 걸기").performClick()
        await("채팅에 카드를 올렸어요")
        rule.onNodeWithText("다시 걸기").assertIsNotEnabled()
        assertEquals(1, server.count("/v1/phone-calls/p1/redial"))
    }

    @Test
    fun 걸_수_없는_번호의_기록은_까닭을_보이고_다시_걸기가_없다() {
        record("completed", detail = """"redialBlocked":"그 번호는 걸 수 없어요.",""")
        rule.onNodeWithText("그 번호는 걸 수 없어요.").assertExists()
        rule.onNodeWithText("다시 걸기").assertDoesNotExist()
        shot("phone-real-record-blocked")
    }

    @Test
    fun 다시_걸기가_거절되면_서버의_까닭을_그대로_보인다() {
        server.on("POST", "/v1/phone-calls/p1/redial", """{"error":{"code":"blocked_number","message":"그 번호는 걸 수 없어요."}}""", 409)
        record("completed")
        rule.onNodeWithText("다시 걸기").performClick()
        await("그 번호는 걸 수 없어요.")
        rule.onNodeWithText("보내지 못했어요", substring = true).assertDoesNotExist()
        rule.onNodeWithText("다시 걸기").assertDoesNotExist()
    }

    @Test
    fun 걸려_온_전화는_다시_걸기_없이_지운다() {
        server.on("DELETE", "/v1/phone-inbound/p1", "{}")
        record("completed", ""","inbound":true""")
        rule.onNodeWithText("걸려 온 전화").assertExists()
        rule.onNodeWithText("다시 걸기").assertDoesNotExist()
        rule.onNodeWithText("이름 바꾸기").assertDoesNotExist()
        shot("phone-inbound-record")
        rule.onNodeWithText("삭제").performClick()
        rule.onAllNodes(hasText("삭제")).onLast().performClick()
        awaitRequest("DELETE", "/v1/phone-inbound/p1")
    }

    @Test
    fun 설정에서_저장한_내_번호를_지운다() {
        server.on("GET", "/v1/me/phone", """{"number":"010-1234-5678"}""")
        server.on("DELETE", "/v1/me/phone", "{}")
        show { MyTab({}, { emptyList() }, NotificationSetting(), "콩이", PermissionUi(), onTalk = {}, startPage = "MyNumber") }
        await("010-1234-5678")
        shot("phone-my-number")
        rule.onNodeWithText("삭제").performClick()
        awaitRequest("DELETE", "/v1/me/phone")
    }
}

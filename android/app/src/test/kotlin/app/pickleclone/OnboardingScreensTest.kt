package app.pickleclone

import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.NotificationKind
import app.pickleclone.ui.Notifier
import app.pickleclone.ui.PickleRoot

@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class OnboardingScreensTest {
    @get:Rule
    val rule = createAndroidComposeRule<androidx.activity.ComponentActivity>()

    private lateinit var fake: FakeServer
    private lateinit var h: Harness

    private fun open(step: String, pickle: String = "null", notifier: Notifier = Notifier.None) {
        fake.on("GET", "/v1/me", """{"user":{"id":"u1"},"pickle":$pickle,"onboardingStep":"$step"}""")
        runBlocking { h.controller.start() }
        rule.setContent { PickleTheme { PickleRoot(h.controller, notifier) } }
    }

    @Before
    fun setUp() {
        fake = FakeServer()
        h = Harness(fake)
        h.store.save(StoredSession("a1", "r1", "u1"))
    }

    @After
    fun tearDown() = fake.shutdown()

    private fun text(label: String) = rule.onNode(hasSetTextAction() and androidx.compose.ui.test.hasContentDescription(label))

    @Test
    fun 이름과_생년월일과_약관을_한_화면에서_받고_약관을_체크해야_다음이_켜진다() {
        fake.on("POST", "/v1/onboarding/terms", """{"onboardingStep":"profile"}""")
        fake.on("POST", "/v1/onboarding/profile", """{"onboardingStep":"pickle_name"}""")
        open("terms")
        rule.onNodeWithText("이용 약관").assertExists()
        text("이름").performTextInput("민수")
        text("년").performTextInput("1990")
        text("월").performTextInput("01")
        text("일").performTextInput("31")
        rule.onNodeWithText("다음").assertIsNotEnabled()
        rule.onNodeWithText("약관에 동의해요").performClick()
        rule.onNodeWithText("다음").assertIsEnabled()
        rule.onNodeWithText("다음").performClick()
        rule.waitUntilExactlyOneExists(androidx.compose.ui.test.hasText("피클의 이름을\n지어 주세요"), 3000)
    }

    @Test
    fun 잘못된_생년월일은_오류_문구() {
        open("profile")
        text("이름").performTextInput("민수")
        text("년").performTextInput("1990")
        text("월").performTextInput("13")
        text("일").performTextInput("40")
        rule.onNodeWithText("없는 날짜예요. 년·월·일을 확인해 주세요.").assertExists()
        rule.onNodeWithText("다음").assertIsNotEnabled()
    }

    @Test
    fun 피클_이름을_넣으면_세팅_중_문구() {
        fake.on("POST", "/v1/onboarding/pickle-name", """{"onboardingStep":"setting"}""")
        open("pickle_name")
        text("피클 이름").performTextInput("삐뺘")
        rule.onNodeWithText("다음").performClick()
        // 소개는 건너뛴다. 주소록이 없는 빌드라 연락처 단계는 지나간다.
        rule.waitUntilExactlyOneExists(androidx.compose.ui.test.hasText("건너뛰기"), 3000)
        fake.on("GET", "/v1/me", """{"user":{"id":"u1"},"pickle":null,"onboardingStep":"setting"}""")
        rule.onNodeWithText("건너뛰기").performClick()
        rule.waitUntilExactlyOneExists(androidx.compose.ui.test.hasText("삐뺘를 세팅하는 중이에요"), 3000)
    }

    @Test
    fun 영문_이름은_조사를_빼고_세팅_중_문구() {
        open("setting", """{"name":"Momo","readyAt":null}""")
        rule.onNodeWithText("Momo 세팅하는 중이에요").assertExists()
    }

    @Test
    fun 세팅이_끝나면_채팅_화면() {
        open("setting", """{"name":"삐뺘","readyAt":null}""")
        rule.onNodeWithText("삐뺘를 세팅하는 중이에요").assertExists()
        fake.on("GET", "/v1/me", """{"user":{"id":"u1"},"pickle":{"name":"삐뺘","readyAt":"2026-12-21T00:00:00Z"},"onboardingStep":"autonomy"}""")
        h.transport.next().pickleReady(1)
        rule.waitUntilExactlyOneExists(androidx.compose.ui.test.hasText("삐뺘"), 5000)
        assertEquals(Screen.Chat("삐뺘"), h.controller.screen.value)
    }

    @Test
    fun 생년월일은_년월일_세_칸으로_받아_칸이_차면_다음_칸으로_가고_서버로_간다() {
        fake.on("POST", "/v1/onboarding/profile", """{"onboardingStep":"pickle_name"}""")
        open("profile")
        text("이름").performTextInput("민수")
        // 년 칸에 4자리, 월 칸에 2자리를 넣으면 초점이 다음 칸으로 넘어가 이어서 입력된다.
        text("년").performTextInput("1990")
        text("월").performTextInput("01")
        text("일").performTextInput("31")
        rule.onNodeWithText("다음").performClick()
        rule.waitUntilExactlyOneExists(androidx.compose.ui.test.hasText("피클의 이름을\n지어 주세요"), 3000)
        val sent = fake.requests.first { it.path == "/v1/onboarding/profile" }.body.readUtf8()
        assertTrue(sent, sent.contains("\"birthDate\":\"1990-01-31\""))
    }

    @Test
    fun 나의_피클_탭에서_로그아웃하면_로그인_화면() {
        fake.on("POST", "/v1/auth/logout", "", 204)
        open("done")
        rule.tab("나의 피클")
        rule.onNodeWithText("내 계정").performScrollTo().performClick()
        rule.onNodeWithText("로그인된 기기").performClick()
        rule.onNodeWithText("이 기기 로그아웃").performClick()
        rule.onNodeWithText("로그아웃").performClick()
        rule.waitUntilExactlyOneExists(androidx.compose.ui.test.hasText("로그인"), 3000)
        assertEquals(1, fake.count("/v1/auth/logout"))
        assertEquals(null, h.store.load())
    }

    @Test
    fun 루트가_받은_알림과_앱_버전이_화면까지_이어진다() {
        val asked = mutableSetOf<NotificationKind>()
        open("done", notifier = object : Notifier by Notifier.None {
            override fun unblock(kind: NotificationKind): (() -> Unit)? {
                asked += kind
                return null
            }
        })
        fake.on("GET", "/v1/me", """{"user":{"id":"u1"},"pickle":null,"onboardingStep":"done","settings":{"notifyTaskDone":true,"notifyPeer":true}}""")
        rule.tab("나의 피클")
        rule.onNodeWithText("앱 버전: 0.1.1 (1)").assertExists()
        rule.onNodeWithText("알림 설정").performScrollTo().performClick()
        rule.waitUntil(3000) { NotificationKind.TaskDone in asked }
    }

    @Test
    fun 로그인_화면에서_시스템_뒤로_가기는_초대_코드_화면으로() {
        runBlocking { h.controller.start() }
        h.store.clear()
        rule.setContent { PickleTheme { PickleRoot(h.controller, Notifier.None) } }
        h.controller.haveAccount()
        rule.waitUntilExactlyOneExists(androidx.compose.ui.test.hasText("로그인"), 3000)
        rule.runOnUiThread { rule.activity.onBackPressedDispatcher.onBackPressed() }
        rule.waitUntilExactlyOneExists(androidx.compose.ui.test.hasText("초대 코드를\n입력해 주세요"), 3000)
    }

    @Test
    fun 이름_화면에서_뒤로_가면_앱을_뒤로_보내고_입력은_그대로다() {
        fake.on("GET", "/v1/me", """{"user":{"id":"u1"},"pickle":null,"onboardingStep":"profile"}""")
        runBlocking { h.controller.start() }
        var left = 0
        rule.setContent { PickleTheme { PickleRoot(h.controller, Notifier.None, onLeaveApp = { left++ }) } }
        text("이름").performTextInput("민수")
        rule.runOnUiThread { rule.activity.onBackPressedDispatcher.onBackPressed() }
        rule.waitForIdle()
        assertEquals(1, left)
        rule.onNodeWithText("민수").assertExists()
    }
}

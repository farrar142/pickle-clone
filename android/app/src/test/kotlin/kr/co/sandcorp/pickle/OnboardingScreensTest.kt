package kr.co.sandcorp.pickle

import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.protocol.StoredSession
import kr.co.sandcorp.pickle.ui.PickleRoot

@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class OnboardingScreensTest {
    @get:Rule
    val rule = createComposeRule()

    private lateinit var fake: FakeServer
    private lateinit var h: Harness

    private fun open(step: String, pickle: String = "null") {
        fake.on("GET", "/v1/me", """{"user":{"id":"u1"},"pickle":$pickle,"onboardingStep":"$step"}""")
        runBlocking { h.controller.start() }
        rule.setContent { PickleTheme { PickleRoot(h.controller) } }
    }

    @Before
    fun setUp() {
        fake = FakeServer()
        h = Harness(fake)
        h.store.save(StoredSession("a1", "r1", "u1"))
    }

    @After
    fun tearDown() = fake.shutdown()

    private fun text(label: String) = rule.onNode(hasSetTextAction() and androidx.compose.ui.test.hasText(label, substring = true))

    @Test
    fun 약관은_체크해야_다음이_켜지고_동의하면_이름_화면() {
        fake.on("POST", "/v1/onboarding/terms", """{"onboardingStep":"profile"}""")
        open("terms")
        rule.onNodeWithText("이용 약관").assertExists()
        rule.onNodeWithText("다음").assertIsNotEnabled()
        rule.onNodeWithText("약관에 동의해요").performClick()
        rule.onNodeWithText("다음").assertIsEnabled()
        rule.onNodeWithText("다음").performClick()
        rule.waitUntilExactlyOneExists(androidx.compose.ui.test.hasText("이름과 생년월일을 알려 주세요"), 3000)
    }

    @Test
    fun 잘못된_생년월일은_오류_문구() {
        open("profile")
        text("이름").performTextInput("민수")
        text("생년월일").performTextInput("1990-13-40")
        rule.onNodeWithText("다음").performClick()
        rule.waitUntilExactlyOneExists(androidx.compose.ui.test.hasText("이름과 생년월일(예: 1990-01-31)을 확인해 주세요."), 3000)
    }

    @Test
    fun 피클_이름을_넣으면_세팅_중_문구() {
        fake.on("POST", "/v1/onboarding/pickle-name", """{"onboardingStep":"setting"}""")
        open("pickle_name")
        text("피클 이름").performTextInput("삐뺘")
        rule.onNodeWithText("다음").performClick()
        rule.waitUntilExactlyOneExists(androidx.compose.ui.test.hasText("삐뺘를\n세팅하는 중이에요"), 3000)
    }

    @Test
    fun 세팅이_끝나면_채팅_화면() {
        open("setting", """{"name":"삐뺘","readyAt":null}""")
        rule.onNodeWithText("삐뺘를\n세팅하는 중이에요").assertExists()
        fake.on("GET", "/v1/me", """{"user":{"id":"u1"},"pickle":{"name":"삐뺘","readyAt":"2026-12-21T00:00:00Z"},"onboardingStep":"autonomy"}""")
        h.transport.next().pickleReady(1)
        rule.waitUntilExactlyOneExists(androidx.compose.ui.test.hasText("삐뺘"), 5000)
        assertEquals(Screen.Chat("삐뺘"), h.controller.screen.value)
    }
}

package app.pickleclone

import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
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
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.ui.Notifier
import app.pickleclone.ui.PickleRoot

@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class AuthScreensTest {
    @get:Rule
    val rule = createComposeRule()

    private lateinit var fake: FakeServer
    private lateinit var h: Harness

    @Before
    fun setUp() {
        fake = FakeServer()
        h = Harness(fake)
        runBlocking { h.controller.start() }
    }

    /** 로그인 화면은 뜨자마자 로그인 방법을 읽는다. 그 답을 정하는 시험은 등록한 뒤에 띄운다. */
    private fun show() = rule.setContent { PickleTheme { PickleRoot(h.controller, Notifier.None) } }

    @After
    fun tearDown() = fake.shutdown()

    private fun typeCode(code: String) {
        rule.onNode(hasSetTextAction()).performTextInput(code)
    }

    @Test
    fun 틀린_코드는_오류_문구를_보인다() {
        show()
        fake.on("POST", "/v1/invites/check", """{"error":{"code":"invite_invalid","message":"x"}}""", 400)
        typeCode("WRONG")
        rule.onNodeWithText("확인").performClick()
        rule.waitUntilExactlyOneExists(androidx.compose.ui.test.hasText("초대 코드를 확인해 주세요."), 5000)
        // 코드를 고치면 오류 문구는 사라진다.
        typeCode("X")
        rule.onNodeWithText("초대 코드를 확인해 주세요.").assertDoesNotExist()
    }

    @Test
    fun 쓴_코드는_다른_문구_키보드_완료로도_낸다() {
        show()
        fake.on("POST", "/v1/invites/check", """{"error":{"code":"invite_used"}}""", 409)
        typeCode("USED")
        rule.onNode(hasSetTextAction()).performImeAction()
        rule.waitUntilExactlyOneExists(androidx.compose.ui.test.hasText("이미 사용된 초대 코드예요."), 5000)
    }

    @Test
    fun 맞는_코드는_로그인_버튼으로_넘어간다() {
        show()
        fake.on("POST", "/v1/invites/check", """{"inviteToken":"tok"}""")
        typeCode("GOOD")
        rule.onNodeWithText("확인").performClick()
        rule.waitUntilExactlyOneExists(androidx.compose.ui.test.hasText("Google로 계속하기"), 5000)
        rule.onNodeWithText("카카오로 계속하기").assertExists()
    }

    @Test
    fun 이미_가입했어요는_코드_없이_로그인_경로로_가고_서버를_부르지_않는다() {
        show()
        rule.onNodeWithText("이미 가입했어요").performClick()
        rule.onNodeWithText("Google로 계속하기").assertExists()
        rule.onNodeWithText("카카오로 계속하기").assertExists()
        // 로그인 화면이 방법 목록(/v1/auth/methods)은 읽는다. 초대 코드 확인 같은 다른 요청은 없다.
        assertEquals(emptyList<String>(), fake.requests.mapNotNull { it.path }.filter { it != "/v1/auth/methods" && !it.startsWith("/v1/app-version") })
    }

    @Test
    fun 초대가_필요하다는_오류로_돌아오면_초대_코드_화면과_문구() {
        show()
        rule.onNodeWithText("이미 가입했어요").performClick()
        runBlocking { h.controller.onLink("${fake.baseUrl}/app/ticket?error=invite_required") }
        rule.waitUntilExactlyOneExists(androidx.compose.ui.test.hasText("가입하려면 초대 코드가 필요해요."), 5000)
        rule.onNodeWithText("초대 코드를\n입력해 주세요").assertExists()
    }

    @Test
    fun 로그인_취소로_돌아오면_로그인_화면과_문구() {
        show()
        rule.onNodeWithText("이미 가입했어요").performClick()
        runBlocking { h.controller.onLink("${fake.baseUrl}/app/ticket?error=access_denied") }
        rule.waitUntilExactlyOneExists(androidx.compose.ui.test.hasText("로그인이 취소됐어요."), 5000)
        rule.onNodeWithText("Google로 계속하기").assertExists()
    }

    @Test
    @org.robolectric.annotation.Config(qualifiers = "+en-rUS")
    fun 비밀번호_로그인의_아는_제공자_단추는_화면_언어다() {
        fake.on(
            "GET", "/v1/auth/methods",
            """{"methods":[{"type":"oidc","buttons":[{"id":"google","label":"Google로 계속하기"},{"id":"kakao","label":"카카오로 계속하기"}]},{"type":"password","signup":true}]}""",
        )
        show()
        rule.onNodeWithText("I already have an account").performClick()
        rule.waitUntilExactlyOneExists(androidx.compose.ui.test.hasText("Sign up with email"), 5000)
        rule.onNodeWithText("Continue with Google").assertExists()
        rule.onNodeWithText("Continue with Kakao").assertExists()
    }
}

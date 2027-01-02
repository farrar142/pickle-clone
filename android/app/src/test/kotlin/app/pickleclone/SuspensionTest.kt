package app.pickleclone

import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.Notifier
import app.pickleclone.ui.PickleRoot
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 계정 정지(명세 21 §16.22). */
@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class SuspensionTest {
    @get:Rule
    val rule = createComposeRule()

    private val fake = FakeServer()
    private val h = Harness(fake)

    @After
    fun tearDown() = fake.shutdown()

    /** 화면은 뜰 때 정지 상태를 한 번 더 읽는다. [state] 는 그 답이라, [state] 에만 있는 것이 보이면 그 확인은 끝났다. */
    private fun launch(state: String) {
        h.store.save(StoredSession("a1", "r1", "u1"))
        fake.on("GET", "/v1/me", """{"error":{"code":"account_suspended","message":"x"}}""", 403)
        fake.on("GET", "/v1/account/suspension", """{"suspended":true}""")
        runBlocking { h.controller.start() }
        fake.on("GET", "/v1/account/suspension", state)
        rule.setContent { PickleTheme { PickleRoot(h.controller, Notifier.None) } }
    }

    @Test
    fun `적어 둔 까닭을 그대로 보이고, 풀린 뒤 다시 확인하면 로그인 없이 이어 간다`() {
        launch("""{"suspended":true,"reason":"운영 규칙을 어겼어요."}""")
        rule.waitUntilExactlyOneExists(hasText("운영 규칙을 어겼어요."), 5000)
        rule.onNodeWithText("계정 삭제하기").assertDoesNotExist()

        fake.on("GET", "/v1/account/suspension", """{"suspended":false}""")
        fake.on("GET", "/v1/me", """{"user":{"id":"u1"},"onboardingStep":"terms"}""")
        rule.onNodeWithText("다시 시도").performClick()

        rule.waitUntil(5000) { h.controller.screen.value is Screen.Terms }
        rule.waitUntilDoesNotExist(hasText("운영 규칙을 어겼어요."), 5000)
    }

    @Test
    fun `가입 중에 정지되면 다음 요청에서 정지 화면으로 바뀐다`() {
        h.store.save(StoredSession("a1", "r1", "u1"))
        fake.on("GET", "/v1/me", """{"user":{"id":"u1"},"onboardingStep":"terms"}""")
        runBlocking { h.controller.start() }
        rule.setContent { PickleTheme { PickleRoot(h.controller, Notifier.None) } }
        val suspended = """{"error":{"code":"account_suspended","message":"x"}}"""
        fake.on("GET", "/v1/me", suspended, 403)
        fake.on("POST", "/v1/onboarding/terms", suspended, 403)
        fake.on("GET", "/v1/account/suspension", """{"suspended":true,"reason":"운영 규칙을 어겼어요."}""")

        runBlocking { h.controller.agreeTerms("1") }

        rule.waitUntilExactlyOneExists(hasText("운영 규칙을 어겼어요."), 5000)
    }

    @Test
    fun `까닭이 없으면 기본 문구이고, 로그아웃과 계정 삭제가 있다`() {
        fake.on("GET", "/v1/me/deletion", """{"pickleName":"콩이","tasks":0,"schedules":0,"calls":0,"connections":[]}""")
        launch("""{"suspended":true,"accountDeletion":true}""")
        // 기본 문구는 까닭을 받기 전에도 보인다. 답이 온 뒤의 단추를 기다린다.
        rule.waitUntilExactlyOneExists(hasText("계정 삭제하기"), 5000)
        rule.onNodeWithText("이 계정은 이용이 정지되었어요.").assertExists()

        rule.onNodeWithText("계정 삭제하기").performClick()
        rule.waitUntil(5000) { fake.count("/v1/me/deletion") == 1 }
        rule.onNodeWithText("닫기").performClick()
        rule.onNodeWithText("로그아웃").performClick()

        rule.waitUntil(5000) { h.controller.screen.value is Screen.Login }
        rule.waitUntilDoesNotExist(hasText("이 계정은 이용이 정지되었어요."), 5000)
    }
}

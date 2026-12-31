package app.pickleclone

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.LocalUsage
import app.pickleclone.ui.rememberUsage
import kotlinx.coroutines.flow.MutableSharedFlow
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 명세 21 §3: 한도에 닿으면 입력을 막고, 「나의 피클」의 사용량 카드에서 티켓을 쓴다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class UsageScreenTest {
    @get:Rule
    val rule = createComposeRule()

    private val fake = FakeServer()

    @After
    fun down() = fake.shutdown()

    private fun usage(exhausted: Boolean, tickets: Int) =
        """{"enabled":true,"percent":${if (exhausted) 100 else 0},"resetAt":"2099-01-01T00:00:00.000Z","exhausted":$exhausted,"tickets":$tickets,"auto":false}"""

    private fun show() {
        val api = PickleApi(fake.baseUrl)
        val sessions = SessionManager(api, InMemorySessionStore().apply { save(StoredSession("a", "r", "u1")) })
        val server = ProactiveServer(api, sessions, MutableSharedFlow<ServerEvent.Proactive>())
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalUsage provides rememberUsage(server)) {
                    ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {})
                }
            }
        }
    }

    private fun waitForText(text: String) =
        rule.waitUntil(5_000) { runCatching { rule.onNodeWithText(text, substring = true).assertExists() }.isSuccess }

    @Test
    fun 한도에_닿으면_입력이_막히고_카드에서_티켓을_쓴다() {
        fake.on("GET", "/v1/usage", usage(exhausted = true, tickets = 1))
        fake.on("POST", "/v1/usage/tickets/use", usage(exhausted = false, tickets = 0).dropLast(1) + ""","result":"used"}""")
        show()
        waitForText("오늘 한도를 다 썼어요")
        rule.onNodeWithContentDescription("보내기").assertIsNotEnabled()

        rule.onNodeWithText("나의 피클").performClick()
        rule.onNodeWithText("일일 사용량 한도").assertExists()
        rule.onNodeWithText("티켓 1장").assertExists()
        fake.on("GET", "/v1/usage", usage(exhausted = false, tickets = 0))
        rule.onNodeWithText("티켓 사용").performClick()
        waitForText("티켓 0장")
        rule.onNodeWithText("오늘 한도를 다 썼어요", substring = true).assertDoesNotExist()
        rule.onNodeWithText("티켓 사용").assertIsNotEnabled()
    }
}

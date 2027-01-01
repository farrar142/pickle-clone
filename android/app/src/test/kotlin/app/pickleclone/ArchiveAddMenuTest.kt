package app.pickleclone

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.ArchiveActions
import app.pickleclone.protocol.ArchiveState
import app.pickleclone.ui.ArchiveTab
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveUi
import kotlinx.coroutines.flow.MutableSharedFlow
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 명세 21 §16.5: 보관함 + 는 무엇을 만들지 묻고, 문서·그림은 서버에 있을 때만 보인다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ArchiveAddMenuTest {
    @get:Rule
    val rule = createComposeRule()

    private val fake = FakeServer()
    private val asked = mutableListOf<String>()

    @After
    fun down() = fake.shutdown()

    private fun show(features: String) {
        fake.on("GET", "/v1/features", features)
        val api = PickleApi(fake.baseUrl)
        val sessions = SessionManager(api, InMemorySessionStore().apply { save(StoredSession("a", "r", "u1")) })
        val server = ProactiveServer(api, sessions, MutableSharedFlow<ServerEvent.Proactive>())
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = server)) {
                    ArchiveTab(ArchiveState(loaded = true), ArchiveActions(), onAsk = { asked += it }, pickleName = "콩이")
                }
            }
        }
        rule.waitUntil(5_000) { fake.count("/v1/features") > 0 }
    }

    @Test
    fun 그림_만들기를_누르면_내_말로_보낸다() {
        show("""{"imageGeneration":true}""")
        rule.waitUntil(5_000) { runCatching { rule.onNodeWithContentDescription("만들기").assertExists() }.isSuccess }
        rule.onNodeWithContentDescription("만들기").performClick()
        rule.onNodeWithText("문서 만들기").assertDoesNotExist()
        rule.onNodeWithText("그림 만들기").performClick()
        rule.waitForIdle()
        assertEquals(listOf("그림을 만들고 싶어"), asked)
    }

    @Test
    fun 무엇을_만들지_묻고_직접_적어_보낸다() {
        show("{}")
        rule.onNodeWithContentDescription("만들기").performClick()
        rule.onNodeWithText("콩이, 함께 무엇을 만들까요?").assertExists()
        rule.onNodeWithText("웹 페이지 만들기").assertExists()
        rule.onNodeWithText("그림 만들기").assertDoesNotExist()
        rule.onNodeWithText("직접 적기").performTextInput("가게 소개 글")
        rule.onNodeWithText("만들기 요청").performClick()
        rule.waitForIdle()
        assertEquals(listOf("가게 소개 글"), asked)
    }
}

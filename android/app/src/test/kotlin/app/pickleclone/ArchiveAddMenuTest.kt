package app.pickleclone

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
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

/** 명세 18 §10: 보관함 + 는 서버에 있는 것만 보인다. */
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
                    ArchiveTab(ArchiveState(loaded = true), ArchiveActions(), onAsk = { asked += it })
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
    fun 만들_수_있는_것이_없으면_단추가_없다() {
        show("{}")
        rule.waitForIdle()
        rule.onNodeWithContentDescription("만들기").assertDoesNotExist()
    }
}

package app.pickleclone

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import kotlinx.coroutines.flow.MutableSharedFlow
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.call.LocalSamplePlayer
import app.pickleclone.ui.call.SamplePlayer
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.PickleProfile
import app.pickleclone.ui.proactive.ProactiveUi
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PickleVoiceTest {
    @get:Rule
    val rule = createComposeRule()

    private val fake = FakeServer()
    private val played = java.util.concurrent.CopyOnWriteArrayList<String>()
    private var hold = false
    private val player = object : SamplePlayer {
        override suspend fun play(wav: ByteArray) {
            played += wav.decodeToString()
            if (hold) kotlinx.coroutines.awaitCancellation()
        }
    }

    @After
    fun down() = fake.shutdown()

    private fun show(voices: String) {
        fake.on("GET", "/v1/pickle/voice", voices)
        val api = PickleApi(fake.baseUrl)
        val sessions = SessionManager(api, InMemorySessionStore().apply { save(StoredSession("a", "r", "u1")) })
        val server = ProactiveServer(api, sessions, MutableSharedFlow<ServerEvent.Proactive>())
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = server), LocalSamplePlayer provides player) { PickleProfile("삐뺘", {}, {}, voiceReady = true) }
            }
        }
    }

    private fun await(text: String) = rule.waitUntil(5_000) { rule.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }

    @Test
    fun 목소리를_고르면_저장한다() {
        fake.on("PUT", "/v1/pickle/voice", """{"voice":"b"}""")
        show("""{"voices":[{"id":"a","label":"선히"},{"id":"b","label":"인준"}],"voice":"a"}""")
        await("목소리")
        rule.onNodeWithText("선히").assertExists()
        rule.onNodeWithText("목소리").performClick()
        rule.onNodeWithText("인준").performClick()
        rule.waitUntil(5_000) { fake.requests.any { it.method == "PUT" } }
        assertEquals("""{"voice":"b"}""", fake.requests.single { it.method == "PUT" }.body.readUtf8())
        rule.onNodeWithText("인준").assertIsSelected()
    }

    @Test
    fun 재생을_누르면_견본을_틀고_받지_못하면_알린다() {
        fake.on("GET", "/v1/pickle/voice/a/preview?lang=ko", "RIFF")
        fake.on("GET", "/v1/pickle/voice/b/preview?lang=ko", """{"error":{"code":"preview_failed"}}""", status = 502)
        show("""{"voices":[{"id":"a","label":"선히"},{"id":"b","label":"인준"}],"voice":"a"}""")
        await("목소리")
        rule.onNodeWithText("목소리").performClick()
        rule.onNodeWithContentDescription("선히 들어 보기").performClick()
        rule.waitUntil(5_000) { played.toList() == listOf("RIFF") }
        rule.onNodeWithContentDescription("인준 들어 보기").performClick()
        await("들려주지 못했어요")
        rule.onNodeWithText("선히").assertIsSelected()
    }

    @Test
    fun 고를_것이_없으면_줄이_없다() {
        show("""{"voices":[],"voice":null}""")
        rule.waitUntil(5_000) { fake.count("/v1/pickle/voice") > 0 }
        rule.waitForIdle()
        rule.onNodeWithText("목소리").assertDoesNotExist()
    }

    @Test
    fun 트는_동안_그_줄은_멈춤_버튼이다() {
        hold = true
        fake.on("GET", "/v1/pickle/voice/a/preview?lang=ko", "RIFF")
        show("""{"voices":[{"id":"a","label":"선히"},{"id":"b","label":"인준"}],"voice":"a"}""")
        await("목소리")
        rule.onNodeWithText("목소리").performClick()
        rule.onNodeWithContentDescription("선히 들어 보기").performClick()
        rule.waitUntil(5_000) { played.isNotEmpty() }
        rule.onNodeWithContentDescription("선히 들어 보기 멈추기").performClick()
        rule.onNodeWithContentDescription("선히 들어 보기").assertExists()
    }
}

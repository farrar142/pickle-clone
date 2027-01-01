package app.pickleclone

import android.Manifest
import android.app.Application
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.onRoot
import androidx.test.core.app.ApplicationProvider
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.AttachmentLibrary
import app.pickleclone.protocol.AttachmentTray
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.DictationServer
import app.pickleclone.protocol.DictationSession
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.PcmRecorder
import app.pickleclone.protocol.PickSource
import app.pickleclone.protocol.PickedFile
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.AttachmentUi
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.LocalAttachments
import app.pickleclone.ui.dictation.DictationUi
import app.pickleclone.ui.dictation.LocalDictation
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File

/** 첨부가 붙은 입력칸에서 받아쓰기. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class AttachmentDictationTest {
    @get:Rule
    val rule = createComposeRule()

    private val server = MockWebServer()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    private val dictationServer = object : DictationServer {
        override suspend fun session(lang: String): ApiResult<DictationSession> = ApiResult.Ok(DictationSession(mode = "server"))

        override suspend fun transcribe(lang: String, pcm: ByteArray): ApiResult<String> = ApiResult.Ok("내일 치과")
    }

    private var recorded = 6_400

    private val recorder = object : PcmRecorder {
        override fun start(onLevel: (Float) -> Unit, onChunk: (ByteArray) -> Unit) = true

        override fun stop() = ByteArray(recorded)

        override fun cancel() = Unit
    }

    @Before
    fun setUp() {
        shadowOf(ApplicationProvider.getApplicationContext<Application>()).grantPermissions(Manifest.permission.RECORD_AUDIO)
        // 올리기는 답하지 않아 계속 올리는 중이다.
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse =
                if (request.method == "POST") MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE) else MockResponse().setResponseCode(500)
        }
        server.start()
    }

    @After
    fun tearDown() {
        scope.cancel()
        server.shutdown()
    }

    @Test
    fun 올리는_중에도_받아쓰고_첨부는_남는다() {
        val api = PickleApi(server.url("/").toString().trimEnd('/'))
        val sessions = SessionManager(api, InMemorySessionStore().also { it.save(StoredSession("a1", "r1", "u1")) })
        val library = AttachmentLibrary(api, sessions)
        val tray = AttachmentTray(api, sessions, scope, library, newClientId = { "cid-1" })
        val file = File.createTempFile("attach", ".txt").apply { writeText("hello"); deleteOnExit() }
        tray.add(listOf(PickSource("a.txt", "text/plain") { PickedFile(file.path, "a.txt", "text/plain", 5) }))
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(
                    LocalAttachments provides AttachmentUi(tray, library),
                    LocalDictation provides DictationUi(dictationServer, recorder),
                ) {
                    ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {})
                }
            }
        }
        val attached = "a.txt, 올리기 취소"
        // 올리는 중에는 몇 % 인지 적는다.
        rule.onNodeWithText("%", substring = true, useUnmergedTree = true).assertExists()

        rule.onNodeWithContentDescription("받아쓰기").performClick()
        rule.onNodeWithText("확인").performClick()
        rule.onNodeWithText("중지").assertIsDisplayed()
        rule.onNodeWithContentDescription(attached).assertIsDisplayed()

        rule.onNodeWithText("중지").performClick()
        rule.onNodeWithText("내일 치과").assertIsDisplayed()
        rule.onNodeWithContentDescription(attached).assertIsDisplayed()
        rule.onNodeWithContentDescription("보내기").assertIsNotEnabled()
    }

    @Test
    fun 받아쓰기_실패_글은_다른_동작을_하면_사라진다() {
        recorded = 0
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalDictation provides DictationUi(dictationServer, recorder)) {
                    ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {})
                }
            }
        }
        rule.onNodeWithContentDescription("받아쓰기").performClick()
        rule.onNodeWithText("확인").performClick()
        rule.onNodeWithText("중지").performClick()
        rule.onNodeWithText("말소리를 알아듣지 못했어요").assertIsDisplayed()

        rule.onRoot().performClick()
        rule.onNodeWithText("말소리를 알아듣지 못했어요").assertDoesNotExist()
    }
}

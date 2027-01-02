package app.pickleclone

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.AttachmentLibrary
import app.pickleclone.protocol.AttachmentTray
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.PickSource
import app.pickleclone.protocol.PickedFile
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.StoredSession
import app.pickleclone.protocol.UploadPhase
import app.pickleclone.ui.AttachmentUi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import app.pickleclone.protocol.ReportRequest
import app.pickleclone.ui.LocalReports
import app.pickleclone.ui.ReportOverlay
import app.pickleclone.ui.ReportsUi
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.NotificationSetting
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import app.pickleclone.ui.LocalFeedbackEmail
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 명세 16 §10: 문제 신고와 「모든 알림」. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ReportScreenTest {
    @get:Rule
    val rule = createComposeRule()

    private val sent = mutableListOf<ReportRequest>()
    private var answer: ApiResult<Unit> = ApiResult.Ok(Unit)
    private val saved = mutableListOf<Boolean>()

    private fun show(chat: ChatState = ChatState(), files: (() -> AttachmentUi)? = null) {
        val reports = ReportsUi("1.0.0", "Pixel", files) {
            sent += it
            answer
        }
        val notifications = NotificationSetting(load = { true }, loadAll = { true }, saveAll = { saved.add(it) })
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalReports provides reports) {
                    ChatHomeScreen("삐뺘", chat, {}, { _, _ -> }, {}, notifications = notifications)
                    ReportOverlay()
                }
            }
        }
    }

    private fun tap(text: String) = rule.onNodeWithText(text).performClick()
    private fun scrollTap(text: String) = rule.onNodeWithText(text).performScrollTo().performClick()
    private fun write(text: String) = rule.onNodeWithContentDescription("문제").performScrollTo().performTextInput(text)

    @Test
    fun 종류와_열_자가_있어야_보내고_실패하면_적은_글이_남는다() {
        show()
        rule.tab("나의 피클")
        scrollTap("문제 신고")
        scrollTap("기타")
        write("짧다")
        // 보내기는 밀지 않아도 보인다.
        rule.onNodeWithText("보내기").assertIsDisplayed().assertIsNotEnabled()
        answer = ApiResult.Failure(500, null)
        write(" 그리고 이어서 더 적은 설명")
        tap("보내기")
        rule.onNodeWithText("보내지 못했어요").assertExists()
        rule.onNodeWithText("짧다 그리고 이어서 더 적은 설명", substring = false).assertExists()
        answer = ApiResult.Ok(Unit)
        tap("보내기")
        rule.onNodeWithText("보냈어요. 보내 주셔서 고마워요").assertExists()
        assertEquals("other", sent.last().kind)
        assertEquals(null, sent.last().messageText)
    }

    @Test
    fun 네_칸을_적어_보내면_서버에_남기고_메일로도_전한다() {
        val opened = mutableListOf<String>()
        val uris = object : UriHandler {
            override fun openUri(uri: String) { opened += uri }
        }
        val reports = ReportsUi("1.0.0", "Pixel") {
            sent += it
            ApiResult.Ok(Unit)
        }
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalReports provides reports, LocalFeedbackEmail provides "help@example.com", LocalUriHandler provides uris) {
                    ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {})
                }
            }
        }
        rule.tab("나의 피클")
        scrollTap("문제 신고")
        scrollTap("채팅")
        write("답이 오지 않아요 계속")
        for ((field, value) in listOf("재현" to "두 번 보냄", "기대" to "답", "실제" to "없음")) rule.onNodeWithContentDescription(field).performScrollTo().performTextInput(value)
        tap("보내기")
        rule.onNodeWithText("보냈어요. 보내 주셔서 고마워요").assertExists()
        assertEquals("문제\n답이 오지 않아요 계속\n\n재현\n두 번 보냄\n\n기대\n답\n\n실제\n없음", sent.single().body)
        assertTrue(opened.single().startsWith("mailto:help@example.com?subject="))
    }

    @Test
    fun 관련_항목은_여덟_개가_정한_차례로_서고_프로필을_골라_보낸다() {
        show()
        rule.tab("나의 피클")
        scrollTap("문제 신고")
        val kinds = rule.onAllNodes(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.RadioButton)).fetchSemanticsNodes()
        assertEquals(
            listOf("계정", "채팅", "음성·아바타", "친구·다른 피클", "개인정보·공개 범위", "프로필", "연결된 앱", "기타"),
            kinds.map { node -> node.config[SemanticsProperties.Text].joinToString { it.text } },
        )
        scrollTap("프로필")
        write("프로필 사진이 바뀌지 않아요")
        tap("보내기")
        rule.waitForIdle()
        assertEquals("profile", sent.single().kind)
    }

    @Test
    fun 말풍선에서_열면_체크한_때만_그_글을_붙인다() {
        show(ChatState(items = listOf(ChatItem("a", "a", null, "agent", "text", JsonObject(mapOf("text" to JsonPrimitive("엉뚱한 답"))), 1)), loaded = true))
        rule.onNodeWithText("엉뚱한 답").performSemanticsAction(SemanticsActions.OnLongClick)
        tap("문제 신고")
        write("물은 것과 다른 답이 왔어요")
        scrollTap("이 글 함께 보내기")
        tap("보내기")
        rule.waitForIdle()
        assertEquals("chat" to "엉뚱한 답", sent.single().kind to sent.single().messageText)
    }

    @Test
    fun 모든_알림은_끌_때_묻고_저장한다() {
        show()
        rule.tab("나의 피클")
        scrollTap("알림 설정")
        tap("모든 알림")
        rule.onNodeWithText("모든 알림을 끌까요?").assertExists()
        tap("끄기")
        rule.waitForIdle()
        assertEquals(listOf(false), saved)
        rule.onNodeWithText("작업 끝").assertIsOff()
    }

    @Test
    fun 스크린샷과_녹화는_다_올린_뒤에_신고와_함께_보낸다() {
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) =
                MockResponse().setBody("""{"id":"art-1","name":"a.png","mime":"image/png","size":1,"createdAt":"t"}""")
        }
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val store = InMemorySessionStore().also { it.save(StoredSession("a1", "r1", "u1")) }
        val api = PickleApi(server.url("/").toString().trimEnd('/'))
        val sessions = SessionManager(api, store)
        val library = AttachmentLibrary(api, sessions)
        val tray = AttachmentTray(api, sessions, scope, library, limit = 5)
        show(files = { AttachmentUi(tray, library) })
        rule.tab("나의 피클")
        scrollTap("문제 신고")
        scrollTap("기타")
        write("화면이 이렇게 보여요")
        rule.onNodeWithText("스크린샷·녹화 붙이기").performScrollTo().assertExists()
        assertEquals(5, tray.state.value.remaining)
        val file = java.io.File.createTempFile("shot", ".png").apply { writeText("x"); deleteOnExit() }
        tray.add(listOf(PickSource("a.png", "image/png") { PickedFile(file.path, "a.png", "image/png", 1) }))
        rule.waitUntil(5_000) { tray.state.value.items.singleOrNull()?.phase == UploadPhase.Done }
        tap("보내기")
        rule.waitUntil(5_000) { sent.isNotEmpty() }
        assertEquals(listOf("art-1"), sent.single().attachments)
        scope.cancel()
        server.shutdown()
    }

    @Test
    fun 안쪽_화면에서_돌아오면_나의_피클은_보던_자리다() {
        show()
        rule.tab("나의 피클")
        scrollTap("문제 신고")
        rule.onNodeWithContentDescription("뒤로").performClick()
        rule.onNodeWithText("문제 신고").assertIsDisplayed()
    }
}

package app.pickleclone

import app.pickleclone.ui.ArchiveTab
import androidx.compose.ui.test.performScrollTo
import org.jetbrains.compose.resources.getString
import kotlinx.coroutines.runBlocking
import app.pickleclone.ui.savedNotice
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertCountEquals
import app.pickleclone.protocol.ArchiveState
import app.pickleclone.protocol.Artifact
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.AttachmentLibrary
import app.pickleclone.protocol.AttachmentTray
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.ArchiveActions
import app.pickleclone.ui.AttachmentUi
import app.pickleclone.ui.BubbleActions
import app.pickleclone.ui.LocalBubbleActions
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.LocalAttachments
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 명세 21 §16.5: 채팅 사진 보기. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ChatPhotoTest {
    @get:Rule
    val rule = createComposeRule()

    private val fake = FakeServer()
    private val done = mutableListOf<String>()

    @After
    fun down() = fake.shutdown()

    private fun open(attachments: String = """[{"artifactId":"p1","name":"바다.png","mime":"image/png","size":4}]""", tap: String = "바다.png", onFetch: suspend (Artifact) -> String? = { null }) {
        val api = PickleApi(fake.baseUrl)
        val sessions = SessionManager(api, InMemorySessionStore().apply { save(StoredSession("a", "r", "u1")) })
        val library = AttachmentLibrary(api, sessions)
        val tray = AttachmentTray(api, sessions, CoroutineScope(Dispatchers.Unconfined), library)
        val body = Json.parseToJsonElement("""{"text":"","attachments":$attachments}""").jsonObject
        val state = ChatState(items = listOf(ChatItem("a", "a", null, "user", "text", body, 1)), loaded = true)
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalAttachments provides AttachmentUi(tray, library), LocalBubbleActions provides BubbleActions()) {
                    ChatHomeScreen("삐뺘", state, {}, { _, _ -> }, {}, archiveActions = ArchiveActions(onSave = { done += "save ${it.id}" }, onCopy = { done += "copy ${it.id}" }, onFetch = onFetch, onOpenOutside = { done += "outside ${it.id}" }))
                }
            }
        }
        rule.onNodeWithContentDescription(tap).performClick()
    }

    private val video = """[{"artifactId":"v1","name":"clip.mp4","mime":"video/mp4","size":4}]"""

    private fun shows(text: String) = rule.waitUntil(5_000) { rule.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }

    @Test
    fun 저장과_복사를_하고_채팅에서_본다() {
        fake.on("GET", "/v1/artifacts/p1/download", "data")
        // 그림으로 풀 수 없는 내용이어도 Robolectric 은 빈 그림을 준다.
        open()
        shows("저장")
        rule.onNodeWithText("저장").performClick()
        rule.onNodeWithText("복사").performClick()
        rule.onNodeWithText("채팅에서 보기").assertExists()
        assertEquals(listOf("save p1", "copy p1"), done)
    }

    @Test
    fun 불러오지_못하면_알린다() {
        val api = PickleApi(fake.baseUrl)
        val library = AttachmentLibrary(api, SessionManager(api, InMemorySessionStore().apply { save(StoredSession("a", "r", "u1")) }))
        val tray = AttachmentTray(api, SessionManager(api, InMemorySessionStore()), CoroutineScope(Dispatchers.Unconfined), library)
        val photo = Artifact("p1", null, "바다.png", "image/png", 4, "2026-12-03T00:00:00Z")
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalAttachments provides AttachmentUi(tray, library)) { ArchiveTab(ArchiveState(listOf(photo), loaded = true), ArchiveActions()) }
            }
        }
        rule.onNodeWithText("미디어").performClick()
        rule.onNodeWithContentDescription("바다.png").performClick()
        shows("사진을 불러오지 못했어요")
    }

    @Test
    fun 채팅에서_불러오지_못해도_알린다() {
        open()
        shows("사진을 불러오지 못했어요")
        rule.onNodeWithText("저장").assertDoesNotExist()
    }

    @Test
    fun 동영상은_앱_안에서_틀고_저장하고_채팅에서_본다() {
        open(video, "clip.mp4") { "/tmp/clip.mp4" }
        shows("동영상 저장")
        rule.onNodeWithTag("video").assertExists()
        rule.onNodeWithText("1.5×").performClick()
        rule.onNodeWithText("1.5×").assertIsSelected()
        rule.onNodeWithText("채팅에서 보기").assertExists()
        rule.onNodeWithText("동영상 저장").performScrollTo().performClick()
        assertEquals(listOf("save v1"), done)
    }

    @Test
    fun 동영상을_받지_못하면_알리고_저장은_없다() {
        open(video, "clip.mp4")
        shows("동영상을 불러오지 못했어요")
        rule.onNodeWithText("동영상 저장").assertDoesNotExist()
    }

    @Test
    fun 채팅의_파일_카드는_검사하지_않았거나_위험하면_표시한다() {
        val files = """[{"artifactId":"a","name":"가.txt","mime":"text/plain","size":1},{"artifactId":"b","name":"나.txt","mime":"text/plain","size":1,"scan":"flagged"},{"artifactId":"c","name":"다.txt","mime":"text/plain","size":1,"scan":"clean"}]"""
        val body = Json.parseToJsonElement("""{"text":"","attachments":$files}""").jsonObject
        val made = Json.parseToJsonElement("""{"artifactId":"d","name":"라.md","mime":"text/markdown","size":1}""").jsonObject
        val state = ChatState(items = listOf(ChatItem("a", "a", null, "user", "text", body, 1), ChatItem("b", "b", null, "pickle", "file", made, 2)), loaded = true)
        rule.setContent { PickleTheme { ChatHomeScreen("삐뺘", state, {}, { _, _ -> }, {}) } }
        rule.waitForIdle()
        rule.onAllNodesWithText("검사 안 됨").assertCountEquals(2)
        rule.onAllNodesWithText("위험한 파일", substring = true).assertCountEquals(1)
    }

    @Test
    fun 동영상의_저장_결과는_동영상이라고_알린다() = runBlocking {
        val clip = Artifact("v1", null, "clip.mp4", "video/mp4", 1, "")
        assertEquals("동영상을 저장했어요", getString(savedNotice(clip, true)))
        assertEquals("동영상을 처리하지 못했어요", getString(savedNotice(clip, false)))
        assertEquals("저장했어요", getString(savedNotice(clip.copy(mime = "image/png"), true)))
    }
}

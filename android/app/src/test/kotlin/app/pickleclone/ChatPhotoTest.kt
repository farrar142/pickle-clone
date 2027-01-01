package app.pickleclone

import app.pickleclone.ui.ArchiveTab
import app.pickleclone.protocol.ArchiveState
import app.pickleclone.protocol.Artifact
import android.os.Looper
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.test.junit4.createComposeRule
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
import org.robolectric.Shadows.shadowOf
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

    private fun open() {
        val api = PickleApi(fake.baseUrl)
        val sessions = SessionManager(api, InMemorySessionStore().apply { save(StoredSession("a", "r", "u1")) })
        val library = AttachmentLibrary(api, sessions)
        val tray = AttachmentTray(api, sessions, CoroutineScope(Dispatchers.Unconfined), library)
        val body = Json.parseToJsonElement("""{"text":"","attachments":[{"artifactId":"p1","name":"바다.png","mime":"image/png","size":4}]}""").jsonObject
        val state = ChatState(items = listOf(ChatItem("a", "a", null, "user", "text", body, 1)), loaded = true)
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalAttachments provides AttachmentUi(tray, library), LocalBubbleActions provides BubbleActions()) {
                    ChatHomeScreen("삐뺘", state, {}, { _, _ -> }, {}, archiveActions = ArchiveActions(onSave = { done += "save ${it.id}" }, onCopy = { done += "copy ${it.id}" }))
                }
            }
        }
        rule.onNodeWithContentDescription("바다.png").performClick()
    }

    // 응답은 메인 루퍼에서 이어진다. 앞선 시험이 루퍼를 비우면 상태 쓰기 알림이 걸리지 않을 수 있어 직접 보낸다.
    private fun shows(text: String) = rule.waitUntil(5_000) {
        shadowOf(Looper.getMainLooper()).idle()
        Snapshot.sendApplyNotifications()
        runCatching { rule.onNodeWithText(text).assertExists() }.isSuccess
    }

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
}

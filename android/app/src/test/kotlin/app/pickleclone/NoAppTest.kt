package app.pickleclone

import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ApplicationProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ArchiveEngine
import app.pickleclone.protocol.AttachmentLibrary
import app.pickleclone.protocol.MessageAttachment
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.rememberArchiveActions
import app.pickleclone.ui.rememberAttachmentOpener
import app.pickleclone.protocol.ChatState
import app.pickleclone.ui.ChatHomeScreen
import org.junit.After
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class NoAppTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val server = FakeServer()

    @After
    fun down() {
        server.shutdown()
        // FileProvider 는 첫 시험의 캐시 폴더를 정적으로 기억한다. 비우지 않으면 다음 시험의 파일을 모른다고 한다.
        val cache = androidx.core.content.FileProvider::class.java.getDeclaredField("sCache").apply { isAccessible = true }
        (cache.get(null) as MutableMap<*, *>).clear()
    }

    @Test
    fun 열_앱이_없으면_알리고_저장과_공유를_둔다() {
        shadowOf(ApplicationProvider.getApplicationContext<Application>()).checkActivities(true)
        server.on("GET", "/v1/artifacts/a1/download", "data")
        val api = PickleApi(server.baseUrl)
        val library = AttachmentLibrary(api, SessionManager(api, InMemorySessionStore().apply { save(StoredSession("a", "r", "u1")) }))
        lateinit var open: (MessageAttachment) -> Unit
        rule.setContent { PickleTheme { open = rememberAttachmentOpener(library) } }
        rule.runOnIdle { open(MessageAttachment("a1", "예산.xlsx", "application/vnd.ms-excel", 4)) }
        rule.waitUntilExactlyOneExists(hasText("이 파일을 열 수 있는 앱이 없어요"), 5_000)
        rule.onNodeWithText("파일에 저장").assertExists()
        rule.onNodeWithText("공유").assertExists()
    }

    @Test
    fun 형식을_모르는_파일은_다른_앱에_넘기지_않고_알린다() {
        server.on("GET", "/v1/artifacts/a3/download", "data")
        val api = PickleApi(server.baseUrl)
        val library = AttachmentLibrary(api, SessionManager(api, InMemorySessionStore().apply { save(StoredSession("a", "r", "u1")) }))
        lateinit var open: (MessageAttachment) -> Unit
        rule.setContent { PickleTheme { open = rememberAttachmentOpener(library) } }
        rule.runOnIdle { open(MessageAttachment("a3", "data.unknownkind", "application/octet-stream", 4)) }
        rule.waitUntilExactlyOneExists(hasText("이 파일을 열 수 있는 앱이 없어요"), 5_000)
        assertNull(shadowOf(ApplicationProvider.getApplicationContext<Application>()).nextStartedActivity)
    }

    @Test
    fun 채팅에서_연_표_문서는_시스템_앱으로_보내고_열_앱이_없으면_알린다() {
        shadowOf(ApplicationProvider.getApplicationContext<Application>()).checkActivities(true)
        server.on("GET", "/v1/artifacts/a2", """{"id":"a2","name":"예산.xlsx","mime":"application/vnd.ms-excel","size":4}""")
        server.on("GET", "/v1/artifacts/a2/download", "data")
        val api = PickleApi(server.baseUrl)
        val sessions = SessionManager(api, InMemorySessionStore().apply { save(StoredSession("a", "r", "u1")) })
        lateinit var archive: ArchiveEngine
        rule.setContent {
            PickleTheme {
                val scope = rememberCoroutineScope()
                archive = remember { ArchiveEngine(api, sessions, scope) }
                val viewer by archive.viewer.collectAsState()
                ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {}, viewer = viewer, archiveActions = rememberArchiveActions(archive))
            }
        }
        rule.runOnIdle { archive.open("a2", "예산.xlsx") }
        rule.waitUntilExactlyOneExists(hasText("이 파일을 열 수 있는 앱이 없어요"), 5_000)
    }
}

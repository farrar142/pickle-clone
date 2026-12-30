package app.pickleclone

import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ApplicationProvider
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.AttachmentLibrary
import app.pickleclone.protocol.MessageAttachment
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.rememberAttachmentOpener
import org.junit.After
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
    fun down() = server.shutdown()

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
}

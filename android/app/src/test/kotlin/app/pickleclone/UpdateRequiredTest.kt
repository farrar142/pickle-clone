package app.pickleclone

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.ui.Notifier
import app.pickleclone.ui.PickleRoot
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 서버가 정한 최소 판(명세 21 §16.22). */
@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class UpdateRequiredTest {
    @get:Rule
    val rule = createComposeRule()

    private val fake = FakeServer()
    private val h = Harness(fake)

    @After
    fun tearDown() = fake.shutdown()

    @Test
    fun `최소 판보다 낮으면 업데이트만 보인다`() {
        fake.on("GET", "/v1/app-version?platform=android", """{"minVersion":"999.0","updateUrl":"https://example.com/app"}""")
        runBlocking { h.controller.start() }
        val opened = mutableListOf<String>()
        val uris = object : UriHandler {
            override fun openUri(uri: String) {
                opened += uri
            }
        }
        rule.setContent { CompositionLocalProvider(LocalUriHandler provides uris) { PickleTheme { PickleRoot(h.controller, Notifier.None) } } }

        rule.waitUntilExactlyOneExists(hasText("업데이트"), 5000)
        rule.onNodeWithText("이미 가입했어요").assertDoesNotExist()
        rule.onNodeWithText("업데이트").performClick()

        rule.runOnIdle { assertEquals(listOf("https://example.com/app"), opened) }
    }

    @Test
    fun `판은 점으로 나눈 숫자를 차례로 견준다`() {
        assertTrue(versionBelow("0.1.9", "0.1.10"))
        assertTrue(versionBelow("0.1.9-staging", "0.2"))
        assertFalse(versionBelow("0.1.10", "0.1.10"))
        assertFalse(versionBelow("1.0", "0.9.9"))
        assertFalse(versionBelow("0.1.1", "새 판"))
    }
}

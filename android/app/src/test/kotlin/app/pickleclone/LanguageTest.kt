package app.pickleclone

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import app.pickleclone.ui.AppLanguage
import app.pickleclone.ui.Display
import app.pickleclone.ui.DisplayPage
import app.pickleclone.ui.DisplayStore
import app.pickleclone.ui.DisplayTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.ui.LanguagePage
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 앱 안에서 고르는 화면 언어(명세 16 §10). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class LanguageTest {
    @get:Rule
    val rule = createComposeRule()

    private class MemoryStore(val values: MutableMap<String, String> = mutableMapOf()) : DisplayStore {
        override fun get(key: String) = values[key]

        override fun put(key: String, value: String) {
            values[key] = value
        }
    }

    @Test
    fun `고른 언어는 저장되고 다시 열어도 남는다`() {
        val store = MemoryStore()
        val display = Display(store, applyLanguage = { it.tag ?: "ko" })
        rule.setContent { DisplayTheme(display) { LanguagePage(display) } }

        rule.onNodeWithText("휴대폰 설정").assertDoesNotExist()
        rule.onNodeWithText("한국어").performScrollTo().assertIsSelected()
        rule.onNodeWithText("日本語").performScrollTo().performClick()

        rule.runOnIdle { assertEquals(AppLanguage.Japanese, Display(store, applyLanguage = { it.tag ?: "ko" }).language) }
    }

    /** 고른 적이 없으면(예전에 휴대폰 설정으로 둔 것도) 휴대폰 언어에 표시한다. */
    @Test
    fun `고른 적이 없으면 휴대폰 언어에 표시한다`() {
        val display = Display(MemoryStore(mutableMapOf("language" to "System")), applyLanguage = { it.tag ?: "ja" })
        rule.setContent { DisplayTheme(display) { LanguagePage(display) } }

        rule.onNodeWithText("日本語").performScrollTo().assertIsSelected()
    }

    @Test
    fun `앱 안에서 고를 수 없는 휴대폰은 설정 앱으로 안내한다`() {
        val opened = mutableListOf<String>()
        val uris = object : UriHandler {
            override fun openUri(uri: String) {
                opened += uri
            }
        }
        rule.setContent { CompositionLocalProvider(LocalUriHandler provides uris) { PickleTheme { LanguagePage(Display(MemoryStore())) } } }

        rule.onNodeWithText("日本語").assertDoesNotExist()
        rule.onNodeWithText("계속").performClick()

        rule.runOnIdle { assertEquals(listOf("app-settings:"), opened) }
    }

    /** 영어는 한국어보다 길다. 좁은 화면·큰 글씨에서도 마지막 선택지까지 밀어서 누른다. */
    @Test
    @Config(sdk = [35], qualifiers = "+en-rUS-w320dp-h480dp-xhdpi", fontScale = 2f)
    fun `긴 영어 문구는 좁은 화면에서도 끝까지 누를 수 있다`() {
        val display = Display(MemoryStore(), applyLanguage = { it.tag ?: "ko" })
        var page by mutableStateOf(false)
        rule.setContent { DisplayTheme(display) { if (page) LanguagePage(display) else DisplayPage(display) } }

        rule.onNodeWithText("Extra large").performScrollTo().assertIsDisplayed()
        page = true
        rule.onNodeWithText("日本語").performScrollTo().assertIsDisplayed()
    }
}

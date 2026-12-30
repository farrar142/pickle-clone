package app.pickleclone

import android.content.Context
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import app.pickleclone.ui.AppLanguage
import app.pickleclone.ui.Display
import app.pickleclone.ui.DisplayPage
import app.pickleclone.ui.DisplayStore
import app.pickleclone.ui.DisplayTheme
import app.pickleclone.ui.uiLanguage
import java.util.Locale
import org.junit.After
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

    private val context: Context = ApplicationProvider.getApplicationContext()

    private class MemoryStore(val values: MutableMap<String, String> = mutableMapOf()) : DisplayStore {
        override fun get(key: String) = values[key]

        override fun put(key: String, value: String) {
            values[key] = value
        }
    }

    @After
    fun reset() {
        applyLanguage(AppLanguage.System)
    }

    @Test
    fun `고른 언어는 저장되고 다시 열어도 남는다`() {
        val store = MemoryStore()
        val display = Display(store, languageSelectable = true)
        rule.setContent { DisplayTheme(display) { DisplayPage(display) } }

        rule.onNodeWithText("휴대폰 설정").performScrollTo().assertIsSelected()
        rule.onNodeWithText("日本語").performScrollTo().performClick()

        rule.runOnIdle { assertEquals(AppLanguage.Japanese, Display(store, languageSelectable = true).language) }
    }

    @Test
    fun `고른 언어는 알림 글과 날짜에도 쓴다`() {
        applyLanguage(AppLanguage.English)
        assertEquals("Task finished", context.inLanguage(AppLanguage.English).getString(R.string.push_done))
        assertEquals("en", uiLanguage)

        applyLanguage(AppLanguage.Japanese)
        assertEquals("作業完了", context.inLanguage(AppLanguage.Japanese).getString(R.string.push_done))
        assertEquals("ja", Locale.getDefault().language)

        applyLanguage(AppLanguage.System)
        assertEquals("작업 끝", context.inLanguage(AppLanguage.System).getString(R.string.push_done))
        assertEquals("ko", uiLanguage)
    }

    /** 영어는 한국어보다 길다. 좁은 화면·큰 글씨에서도 마지막 선택지까지 밀어서 누른다. */
    @Test
    @Config(sdk = [35], qualifiers = "+en-rUS-w320dp-h480dp-xhdpi", fontScale = 2f)
    fun `긴 영어 문구는 좁은 화면에서도 끝까지 누를 수 있다`() {
        val display = Display(MemoryStore(), languageSelectable = true)
        rule.setContent { DisplayTheme(display) { DisplayPage(display) } }

        rule.onNodeWithText("Phone setting").performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("Extra large").performScrollTo().assertIsDisplayed()
    }
}

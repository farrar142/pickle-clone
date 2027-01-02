package app.pickleclone

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.width
import androidx.compose.material3.MaterialTheme
import app.pickleclone.designsystem.BubbleColor
import app.pickleclone.designsystem.PROFILE_PHOTO_TAG
import app.pickleclone.designsystem.PhotoSize
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.TextSize
import app.pickleclone.protocol.ChatState
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.Display
import app.pickleclone.ui.DisplayStore
import app.pickleclone.ui.DisplayTheme
import app.pickleclone.ui.AppVersion
import app.pickleclone.ui.LocalAppVersion
import app.pickleclone.ui.ThemeChoice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class DisplaySettingsTest {
    @get:Rule
    val rule = createComposeRule()

    private class MemoryStore(val values: MutableMap<String, String> = mutableMapOf()) : DisplayStore {
        override fun get(key: String) = values[key]

        override fun put(key: String, value: String) {
            values[key] = value
        }
    }

    private var bubble = Color.Unspecified
    private var background = Color.Unspecified
    private var bodySize = 0f

    private fun open(display: Display) {
        rule.setContent {
            CompositionLocalProvider(LocalAppVersion provides AppVersion("1", "1")) {
                DisplayTheme(display) {
                    bubble = PickleTheme.colors.bubbleMine
                    background = MaterialTheme.colorScheme.background
                    bodySize = MaterialTheme.typography.bodyMedium.fontSize.value
                    ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {})
                }
            }
        }
    }

    private fun tap(text: String) = rule.onNodeWithText(text).performScrollTo().performClick()

    /** 시험 쪽 변수는 화면을 기다리지 않고 읽히므로 먼저 기다린다. */
    private fun backgroundLuminance(): Float {
        rule.waitForIdle()
        return background.luminance()
    }

    private fun photoWidth() = rule.onNodeWithTag(PROFILE_PHOTO_TAG, useUnmergedTree = true).getUnclippedBoundsInRoot().width

    private fun openPage() {
        rule.tab("나의 피클")
        tap("화면 및 디자인")
    }

    @Test
    fun 고르면_바로_바뀌고_저장한_값은_다시_열어도_남는다() {
        val store = MemoryStore()
        val display = Display(store)
        open(display)
        assertEquals(32.dp, photoWidth())
        val green = bubble
        openPage()
        // 안드로이드에는 테마 항목이 없다.
        rule.onNodeWithText("테마").assertDoesNotExist()
        tap("분홍")
        rule.onNodeWithText("분홍").assertIsSelected()
        rule.waitForIdle()
        assertNotEquals(green, bubble)
        tap("글씨 크게")
        tap("매우 크게")
        rule.waitForIdle()
        assertEquals(15f * TextSize.Large.factor, bodySize, 0.01f)

        val again = Display(store)
        assertEquals(BubbleColor.Pink, again.style.bubble)
        assertEquals(PhotoSize.XLarge, again.style.photo)
        assertEquals(TextSize.Large, again.style.text)
    }

    @Test
    fun 사진_크기는_채팅_머리에_적용되고_숨기면_없다() {
        val display = Display(MemoryStore())
        open(display)
        for ((size, width) in listOf(PhotoSize.Small to 24.dp, PhotoSize.Large to 40.dp, PhotoSize.XLarge to 48.dp)) {
            display.choose(display.style.copy(photo = size))
            rule.waitForIdle()
            assertEquals(width, photoWidth())
        }
        display.choose(display.style.copy(photo = PhotoSize.Hidden))
        rule.onNodeWithTag(PROFILE_PHOTO_TAG, useUnmergedTree = true).assertDoesNotExist()
    }

    @Test
    fun 테마를_고를_수_있는_기기는_고른_밝기를_쓴다() {
        val store = MemoryStore()
        open(Display(store, themeSelectable = true))
        openPage()
        tap("다크")
        assertTrue(backgroundLuminance() < 0.1f)
        tap("라이트")
        assertTrue(backgroundLuminance() > 0.8f)
        assertEquals(ThemeChoice.Light, Display(store, themeSelectable = true).theme)
    }

    @Test
    fun 모르는_저장값은_처음_값이다() {
        val display = Display(MemoryStore(mutableMapOf("bubble" to "무지개", "photo" to "", "text" to "x", "theme" to "?")))
        assertEquals(BubbleColor.Default, display.style.bubble)
        assertEquals(PhotoSize.Normal, display.style.photo)
        assertEquals(TextSize.Normal, display.style.text)
        assertEquals(ThemeChoice.System, display.theme)
    }
}

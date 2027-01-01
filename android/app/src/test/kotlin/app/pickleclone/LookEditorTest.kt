package app.pickleclone

import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.runtime.CompositionLocalProvider
import app.pickleclone.designsystem.LocalPickleLook
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.PickleLook
import app.pickleclone.ui.look.LookEditor
import app.pickleclone.ui.look.LookEditorUi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class LookEditorTest {
    @get:Rule
    val rule = createComposeRule()

    private val saved = mutableListOf<PickleLook?>()

    private fun open(country: String) = rule.setContent {
        PickleTheme { LookEditor(LookEditorUi({ true }, { saved.add(it) }), country, "편집", {}) }
    }

    @Test
    fun 한국은_자음을_고르고_저장해야_바뀐다() {
        open("KR")
        rule.onNodeWithText("자음").performClick()
        rule.onNodeWithText("모양").performClick()
        rule.onNodeWithContentDescription("ㅎ 모양").performScrollTo().performClick()
        rule.onNodeWithContentDescription("ㅎ 모양").assertIsSelected()
        rule.onNodeWithContentDescription("별 모양").assertDoesNotExist()
        assertEquals(emptyList<PickleLook?>(), saved)
        rule.onNodeWithText("저장").performClick()
        rule.waitForIdle()
        assertEquals(listOf<PickleLook?>(PickleLook("shape", "green", "ㅎ", "matte")), saved)
    }

    @Test
    fun 미국은_모양_목록이고_색_칸에_읽을_이름이_있다() {
        open("US")
        rule.onNodeWithText("단색").performClick()
        rule.onNodeWithContentDescription("파랑").performScrollTo().performClick()
        rule.onNodeWithContentDescription("파랑").assertIsSelected()
        rule.onNodeWithText("자음").assertDoesNotExist()
    }

    @Test
    fun 저장_전에_뒤로_가면_바뀌지_않는다() {
        var backed = false
        rule.setContent { PickleTheme { LookEditor(LookEditorUi({ true }, { saved.add(it) }), "KR", "편집", { backed = true }) } }
        rule.onNodeWithText("단색").performClick()
        rule.onNodeWithContentDescription("파랑").performScrollTo().performClick()
        rule.onNodeWithContentDescription("뒤로").performClick()
        assertTrue(backed)
        assertEquals(emptyList<PickleLook?>(), saved)
    }

    @Test
    fun 국가_목록_밖_모양을_쓰고_있으면_두_목록을_다_보인다() {
        rule.setContent {
            CompositionLocalProvider(LocalPickleLook provides PickleLook("shape", "green", "ㅎ", "matte")) {
                PickleTheme { LookEditor(LookEditorUi({ true }, { true }), "US", "편집", {}) }
            }
        }
        rule.onNodeWithText("모양").performClick()
        rule.onNodeWithContentDescription("ㅎ 모양").assertExists().assertIsSelected()
        rule.onNodeWithContentDescription("별 모양").assertExists()
    }
}

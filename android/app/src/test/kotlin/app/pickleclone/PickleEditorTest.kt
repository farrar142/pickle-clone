package app.pickleclone

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.pickleLookPng
import app.pickleclone.protocol.LOOK_MATERIALS
import app.pickleclone.protocol.PickleLook
import app.pickleclone.ui.AccountProfileUi
import app.pickleclone.ui.AccountSave
import app.pickleclone.ui.AccountValues
import app.pickleclone.ui.LocalAccountProfile
import app.pickleclone.ui.look.LocalLookEditor
import app.pickleclone.ui.look.LookEditorUi
import app.pickleclone.ui.proactive.PickleProfile
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** 프로필의 사진·연필이 여는 편집 화면. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PickleEditorTest {
    @get:Rule
    val rule = createComposeRule()

    @Test
    fun 연필을_누르면_한_화면에서_갈래를_옮기고_고른_것이_남는다() {
        val account = AccountProfileUi({ AccountValues("민수", null, "KR", false, "삐뺘", "polite") }, { AccountSave.Saved })
        rule.setContent {
            CompositionLocalProvider(LocalAccountProfile provides account, LocalLookEditor provides LookEditorUi({ true }, { true })) {
                PickleTheme { PickleProfile("삐뺘", {}, {}) }
            }
        }
        // 사진 밖으로 나온 연필 자체를 누른다.
        rule.onNodeWithContentDescription("피클 편집", useUnmergedTree = true).performClick()
        rule.onNodeWithText("피클 편집").assertExists()
        rule.onNodeWithText("✓ 기본").assertExists()
        rule.onNodeWithText("단색").performClick()

        rule.onNodeWithText("이름").performClick()
        rule.onNodeWithText("삐뺘").assertExists()
        rule.onNodeWithText("말투").performClick()
        rule.onNodeWithText("존댓말").assertIsSelected()

        rule.onNodeWithText("모습").performClick()
        rule.onNodeWithText("✓ 단색").assertExists()
    }

    @Test
    fun 재질마다_다르게_그린다() {
        val drawn = LOOK_MATERIALS.map { pickleLookPng(PickleLook("shape", "blue", "round", it), 64).contentHashCode() }
        assertEquals(LOOK_MATERIALS.size, drawn.distinct().size)
    }
}

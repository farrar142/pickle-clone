package app.pickleclone

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.ui.AccountProfileUi
import app.pickleclone.ui.AccountSave
import app.pickleclone.ui.AccountValues
import app.pickleclone.ui.LocalAccountProfile
import app.pickleclone.ui.proactive.PickleProfile
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 말투: 고르면 예시 대화를 보이고, 「(말투) 적용하기」를 눌러야 보낸다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class SpeechStyleTest {
    @get:Rule
    val rule = createComposeRule()

    @Test
    fun 고르면_예시를_보이고_적용하기를_눌러야_한_번_보낸다() {
        val sent = mutableListOf<String>()
        val account = AccountProfileUi({ AccountValues("민수", null, "KR", false, "삐뺘", "polite") }, { AccountSave.Saved })
        rule.setContent {
            CompositionLocalProvider(LocalAccountProfile provides account) { PickleTheme { PickleProfile("삐뺘", {}, { sent += it }) } }
        }
        rule.onNodeWithText("말투").performClick()
        rule.onNodeWithText("존댓말 적용하기").assertIsNotEnabled()

        rule.onNodeWithText("반말").performClick()
        rule.onNodeWithText("반말").assertIsSelected()
        rule.onNodeWithText("편하게 말해 줘").assertExists()
        rule.onNodeWithText("내일 3시에 일정 있어. 알려 줄까?").assertExists()
        assertEquals(emptyList<String>(), sent)

        rule.onNodeWithText("반말 적용하기").performClick()
        rule.onNodeWithText("반말 적용하기").performClick()
        assertEquals(listOf("편하게 말해 줘"), sent)
    }
}

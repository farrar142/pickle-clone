package app.pickleclone

import androidx.activity.ComponentActivity
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.AccountDeletionPreview
import app.pickleclone.ui.AccountDeletionUi
import app.pickleclone.ui.LocalAccountDeletion
import app.pickleclone.ui.basics.AccountDeletionScreen
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 계정 삭제 확인 화면(명세 16 §7). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "+w412dp-h915dp-xhdpi")
class AccountDeletionScreenTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun 피클_이름을_적어야_삭제가_켜지고_다시_로그인이_필요하면_알린다() {
        val sent = mutableListOf<String?>()
        var signedIn = 0
        val ui = AccountDeletionUi(
            enabled = { true },
            preview = { AccountDeletionPreview("콩이", tasks = 1, schedules = 2, calls = 0, connections = listOf("google")) },
            delete = { sent += it; DeleteOutcome.Reauth },
            signInAgain = { signedIn += 1 },
        )
        rule.setContent { PickleTheme { Surface { CompositionLocalProvider(LocalAccountDeletion provides ui) { AccountDeletionScreen() } } } }
        rule.waitUntil(5_000) { rule.onAllNodesWithText("되돌릴 수 없어요").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("작업 1 · 예약 2 · 통화 0").assertExists()
        rule.onNodeWithText("Google 계정", substring = true).assertExists()
        rule.onNodeWithText("네이버 앱 비밀번호", substring = true).assertDoesNotExist()
        val button = rule.onNodeWithText("삭제")
        button.assertIsDisplayed().assertIsNotEnabled()
        rule.onNodeWithContentDescription("피클 이름 「콩이」 적기").performScrollTo().performTextInput(" 콩이 ")
        button.assertIsDisplayed().assertIsEnabled().performClick()
        rule.waitForIdle()
        assertEquals(listOf<String?>("콩이"), sent)
        rule.onNodeWithText("다시 로그인").assertIsDisplayed().performClick()
        assertEquals(1, signedIn)
    }
}

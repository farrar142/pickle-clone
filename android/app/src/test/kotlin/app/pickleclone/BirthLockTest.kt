package app.pickleclone

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import app.pickleclone.protocol.ApiResult
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.ui.AccountProfileUi
import app.pickleclone.ui.AccountSave
import app.pickleclone.ui.AccountValues
import app.pickleclone.ui.LocalAccountProfile
import app.pickleclone.ui.LocalFeedbackEmail
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.protocol.ChatState
import app.pickleclone.ui.LocalReports
import app.pickleclone.ui.ReportsUi
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 만 19세 미만의 생년월일·국가 정정 안내(명세 21 §16.22). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class BirthLockTest {
    @get:Rule
    val rule = createComposeRule()

    private val opened = mutableListOf<String>()

    private fun open(email: String?) {
        val uris = object : UriHandler {
            override fun openUri(uri: String) {
                opened += uri
            }
        }
        val account = AccountProfileUi({ AccountValues("민수", "2012-01-01", "KR", true, "삐뺘") }, { AccountSave.Saved })
        val reports = ReportsUi("1.0.0", "Pixel", null) { ApiResult.Ok(Unit) }
        rule.setContent {
            CompositionLocalProvider(LocalUriHandler provides uris, LocalFeedbackEmail provides email, LocalAccountProfile provides account, LocalReports provides reports) {
                PickleTheme { ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {}) }
            }
        }
        rule.tab("나의 피클")
        rule.onNodeWithText("내 계정").performScrollTo().performClick()
    }

    @Test
    fun `메일 주소가 있으면 그 주소로 메일을 쓴다`() {
        open("help@example.com")

        rule.onNodeWithText("만 19세 미만은 바꿀 수 없어요. 잘못 넣었으면 피클 ID 를 붙여 메일로 요청해 주세요.").performClick()

        // 제목은 퍼센트로 적는다.
        rule.runOnIdle { assertEquals(true, opened.single().startsWith("mailto:help@example.com?subject=%EC%83%9D")) }
    }

    @Test
    fun `메일 주소가 없으면 의견 보내기로 간다`() {
        open(null)

        rule.onNodeWithText("만 19세 미만은 바꿀 수 없어요. 잘못 넣었으면 의견 보내기로 피클 ID 를 함께 알려 주세요.").performClick()

        rule.onNodeWithText("문제 신고").assertExists()
    }
}

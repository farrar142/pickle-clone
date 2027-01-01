package app.pickleclone

import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ChatSearch
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.SearchDay
import app.pickleclone.protocol.SearchDays
import app.pickleclone.protocol.SearchHit
import app.pickleclone.protocol.SearchPage
import app.pickleclone.ui.ChatHomeScreen
import java.time.LocalDate
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "ko-rKR-w411dp-h891dp")
class SearchDatesTest {
    @get:Rule
    val rule = createComposeRule()

    private val today = LocalDate.now()

    private val search = object : ChatSearch {
        override suspend fun search(query: String, cursor: String?) = ApiResult.Ok(SearchPage(listOf(SearchHit("chat", "2026-12-30T00:00:00Z", "합계는 **15,500원**이에요", from = "pickle", seq = 1))))
        override suspend fun searchDays(month: String) = ApiResult.Ok(SearchDays(listOf(today.toString())))
        override suspend fun searchDay(date: String) = ApiResult.Ok(SearchDay(seq = 1))
    }

    @Test
    fun 달력이_뜬_뒤에_받은_대화_날짜를_누를_수_있다() {
        rule.setContent { PickleTheme { ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {}, find = search) } }
        rule.onNodeWithContentDescription("메뉴").performClick()
        rule.onNodeWithText("검색").performClick()
        rule.onNodeWithText("날짜").performClick()
        rule.waitForIdle()
        val day = rule.onNode(hasText("${today.monthValue}월 ${today.dayOfMonth}일", substring = true) and hasClickAction())
        day.assertIsEnabled()
        day.performClick()
        rule.onNodeWithText("이날 채팅 보기").assertExists()
    }

    @Test
    fun 찾은_줄은_표시_기호를_빼고_지은_피클_이름을_쓴다() {
        rule.setContent { PickleTheme { ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {}, find = search) } }
        rule.onNodeWithContentDescription("메뉴").performClick()
        rule.onNodeWithText("검색").performClick()
        rule.onNode(hasSetTextAction() and hasText("찾을 말")).assertIsFocused()
        rule.onNode(hasSetTextAction() and hasText("찾을 말")).performTextInput("영수증")
        rule.onNodeWithContentDescription("찾기").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("합계는 15,500원이에요").assertExists()
        rule.onNodeWithText("삐뺘 · ", substring = true).assertExists()
    }
}

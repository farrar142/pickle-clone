package app.pickleclone

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ArchiveState
import app.pickleclone.protocol.Artifact
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.ViewerState
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.LocalNotYet
import app.pickleclone.ui.NotYet
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 아이폰처럼 보관함·알림·연락처가 없는 앱의 화면. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class NotYetTest {
    @get:Rule
    val rule = createComposeRule()

    private val doc = Artifact("a1", "t1", "맛집.md", "text/markdown", 512, "2026-12-02T00:00:00Z")

    private fun show(content: @Composable () -> Unit) = rule.setContent {
        PickleTheme { CompositionLocalProvider(LocalNotYet provides NotYet.entries.toSet(), content) }
    }

    private fun home(viewer: ViewerState? = null) = show {
        ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {}, archive = ArchiveState(items = listOf(doc), loaded = true), viewer = viewer)
    }

    @Test
    fun 마이에서_보관함_줄과_알림_줄을_감춘다() {
        home()
        rule.onNodeWithText("나의 피클").performClick()
        rule.onNodeWithText("계정 보호").assertExists()
        rule.onNodeWithText("연결").assertDoesNotExist() // 줄이 다 빠진 묶음은 제목도 없다
        for (hidden in listOf("알림 설정", "결제 수단", "차단한 사람")) rule.onNodeWithText(hidden, substring = true).assertDoesNotExist()
    }

    @Test
    fun 연락처_탭은_아직_쓸_수_없다고_답한다() {
        home()
        rule.onNodeWithText("연락처").performClick()
        rule.onNodeWithText("아이폰에서는 아직 쓸 수 없어요").assertExists()
    }

    @Test
    fun 보관함에는_저장과_공유로_들어가는_메뉴가_없다() {
        home()
        rule.onNodeWithText("보관함").performClick()
        rule.onNodeWithText("맛집.md").assertExists()
        rule.onNodeWithContentDescription("더 보기").assertDoesNotExist()
    }

    @Test
    fun 파일을_열면_빈_화면_대신_까닭을_보인다() {
        home(ViewerState.Ready(doc.id, doc, "<p>본문</p>"))
        rule.onNodeWithText("아이폰에서는 아직 쓸 수 없어요").assertExists()
        rule.onNodeWithContentDescription("공유").assertDoesNotExist()
    }
}

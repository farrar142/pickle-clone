package app.pickleclone

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ChatState
import app.pickleclone.ui.CardsUi
import app.pickleclone.ui.ChatHomeScreen
import kotlinx.coroutines.runBlocking
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class KeyReturnTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun 키_때문에_다시_로그인하면_설정을_닫을_때_보던_화면으로_돌아간다() {
        val server = FakeServer()
        val fake = FakeVault(server)
        // 서버에는 키가 있고 이 기기에는 없다.
        fake.signPk = "A".repeat(43)
        val vault = fake.vault(Harness(server))
        runBlocking { vault.refreshAvailable() }
        var signedIn by mutableStateOf(true)
        compose.setContent {
            PickleTheme {
                if (signedIn) ChatHomeScreen("피클", ChatState(loaded = true), {}, { _, _ -> }, onSignOut = { signedIn = false }, cards = CardsUi(vault = vault))
            }
        }
        compose.onNodeWithText("나의 피클").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("연결된 앱 및 서비스").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("연결된 앱 및 서비스").performScrollTo().performClick()
        // 연결 화면에도 「새 키 만들기」가 있고 그 위에 키 설정이 늦게 덮인다. 설정에만 있는 글을 기다린다.
        compose.waitUntil(5_000) { compose.onAllNodesWithText("새 키를 만들면", substring = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithText("새 키 만들기").onLast().performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("새 키를 만들까요?").fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(hasText("새 키 만들기") and hasAnyAncestor(isDialog())).performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("나의 피클").fetchSemanticsNodes().isEmpty() }

        signedIn = true
        compose.waitForIdle()
        runBlocking { vault.onForeground() }
        compose.waitForIdle()
        vault.closeSetup()
        compose.onNodeWithText("피클에 연결된 앱 및 서비스").assertExists()
        compose.onNodeWithText("메시지를 입력하세요").assertDoesNotExist()
    }
}

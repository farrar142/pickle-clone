package app.pickleclone

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.ConnectionState
import app.pickleclone.protocol.LinkPreview
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.LocalLinkPreviews
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class LinkPressTest {
    @get:Rule
    val rule = createComposeRule()

    private val opened = mutableListOf<String>()

    private fun show(role: String, body: String, preview: LinkPreview? = null) {
        val item = ChatItem("m:1", "1", null, role, "text", JsonObject(mapOf("text" to JsonPrimitive(body))), 1)
        val uris = object : UriHandler {
            override fun openUri(uri: String) {
                opened += uri
            }
        }
        rule.setContent {
            CompositionLocalProvider(LocalUriHandler provides uris, LocalLinkPreviews provides { _: String, _: String -> preview }) {
                PickleTheme { ChatHomeScreen("삐뺘", ChatState(items = listOf(item), connection = ConnectionState.Online, loaded = true), {}, { _, _ -> }, {}) }
            }
        }
    }

    private fun press(body: String) = rule.onNodeWithContentDescription(body).performClick()

    @Test
    fun 링크는_여는지_먼저_묻는다() {
        show("user", "https://a.example/x")
        press("https://a.example/x")
        rule.onNodeWithText("링크를 열까요?").assertExists()
        assertEquals(emptyList<String>(), opened)
        rule.onNodeWithText("열기").performClick()
        assertEquals(listOf("https://a.example/x"), opened)
    }

    @Test
    fun 닮은_글자_주소는_실제_주소와_경고를_보인다() {
        show("pickle", "https://аpple.com")
        press("https://аpple.com")
        rule.onNodeWithText("xn--pple-43d.com", substring = true).assertExists()
        rule.onNodeWithText("실제 주소를 확인하세요", substring = true).assertExists()
    }

    @Test
    fun 열_수_없는_형식은_알리고_열지_않는다() {
        show("pickle", "intent://pay")
        press("intent://pay")
        rule.onNodeWithText("열 수 없는 링크").assertExists()
        rule.onNodeWithText("이 형식의 링크는 열 수 없어요.", substring = true).assertExists()
        rule.onNodeWithText("출처", substring = true).assertDoesNotExist()
        rule.onNodeWithText("열기").assertDoesNotExist()
    }

    @Test
    fun 전화번호는_문자를_보낼지_묻는다() {
        show("pickle", "010-1234-5678")
        press("010-1234-5678")
        rule.onNodeWithText("문자를 보낼까요?").assertExists()
        rule.onNodeWithText("문자 보내기").performClick()
        assertEquals(listOf("sms:01012345678"), opened)
    }

    @Test
    fun 전화_링크는_전화_앱을_연다() {
        show("pickle", "tel:010-1234-5678")
        press("tel:010-1234-5678")
        rule.onNodeWithText("전화 앱 열기").performClick()
        assertEquals(listOf("tel:01012345678"), opened)
    }

    @Test
    fun 메일_주소는_메일을_쓸지_묻는다() {
        show("user", "kim@example.com")
        press("kim@example.com")
        rule.onNodeWithText("메일 쓰기").performClick()
        assertEquals(listOf("mailto:kim@example.com"), opened)
    }

    @Test
    fun 링크에는_미리보기_카드가_붙고_누르면_묻는다() {
        show("pickle", "여기 https://a.example/x", LinkPreview("저녁 메뉴", "설명 글", null))
        rule.onNodeWithText("설명 글", useUnmergedTree = true).assertExists()
        rule.onNodeWithText("저녁 메뉴").performClick()
        rule.onNodeWithText("링크를 열까요?").assertExists()
    }
}

package app.pickleclone

import android.view.inputmethod.EditorInfo
import androidx.activity.ComponentActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextInputSelection
import androidx.compose.ui.text.TextRange
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.protocol.CardSnapshot
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import app.pickleclone.ui.CardsUi
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.LOGIN_SERVICES
import app.pickleclone.ui.loginService
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

/** 로그인 카드(명세 20 §2). */
@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class LoginCardTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val server = FakeServer()
    private val node = FakeVault(server)
    private val vault = node.vault(Harness(server))
    private val fixtures = File(System.getProperty("pickle.fixtures")!!)

    // 번들에 `icon`·`topHost` 를 넣는 것은 서버 몫이라 시험에서는 여기서 더한다.
    private val bundle = parseBundle(
        File(fixtures, "bundles/vault-card.bundle.json").readText().let {
            if ("state.topHost" in it) it else it.replace("\"form\": \"{{ state.form }}\",", "\"form\": \"{{ state.form }}\", \"icon\": \"{{ state.icon }}\", \"topHost\": \"{{ state.topHost }}\",")
        },
    )!!

    @After
    fun down() = server.shutdown()

    private fun makeKey() = runBlocking { assertNull(vault.createKey()) }

    private var home by mutableStateOf(true)

    @Composable
    private fun Chat(site: String, extra: String) {
        val state = """{"requestId":"req-1","form":"login","site":"$site","once":false,"status":"open","doneText":""$extra}"""
        PickleTheme {
            if (home) ChatHomeScreen(
                pickleName = "피클",
                state = ChatState(
                    items = listOf(ChatItem("m:c", "c", null, "pickle", "card", Json.parseToJsonElement("""{"cardId":"c1","bundleRef":"vault-card@1"}""").jsonObject, 3)),
                    loaded = true,
                    cards = mapOf("c1" to CardSnapshot(Json.parseToJsonElement(state), 5)),
                ),
                onSend = {},
                onChoose = { _, _ -> },
                onSignOut = {},
                cards = CardsUi(mapOf("vault-card@1" to bundle), "2026-12-22T04:00:00.000Z", vault = vault, holdMillis = 0),
            )
        }
    }

    private fun show(site: String = "shop.example", extra: String = "") = rule.setContent { Chat(site, extra) }

    private fun await(text: String) = rule.waitUntil(5_000) { rule.onAllNodes(hasText(text)).fetchSemanticsNodes().isNotEmpty() }

    private fun awaitField(label: String) = rule.waitUntil(5_000) { rule.onAllNodes(hasContentDescription(label)).fetchSemanticsNodes().isNotEmpty() }

    private fun click(text: String) {
        rule.waitUntil(5_000) { rule.onAllNodes(hasText(text) and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText(text).performScrollTo().performClick()
    }

    private fun clickIcon(label: String) {
        awaitField(label)
        rule.onNodeWithContentDescription(label).performScrollTo().performClick()
    }

    private fun dismissed(): String {
        rule.waitUntil(5_000) { server.count("/v1/vault/requests/req-1/dismiss") == 1 }
        return node.sent("POST", "/v1/vault/requests/req-1/dismiss").single().getValue("reason").jsonPrimitive.content
    }

    private fun value(label: String) = rule.onNodeWithContentDescription(label).fetchSemanticsNode().config[SemanticsProperties.EditableText].text

    private fun type(label: String, text: String) {
        awaitField(label)
        rule.onNodeWithContentDescription(label).performTextInput(text)
    }

    @Test
    fun 키가_없어도_로그인하지_않을게요가_눌린다() {
        show()
        await("암호화 키 만들기")
        click("로그인하지 않을게요")
        assertEquals("closed", dismissed())
    }

    @Test
    fun 키가_다르면_펼침_메뉴로_닫는다() {
        makeKey()
        node.keyStore.keys.clear()
        show()
        await("새 키 만들기")
        click("로그인 정보를 모르겠어요")
        click("비밀번호를 모르겠어요")
        assertEquals("forgot", dismissed())
    }

    @Test
    fun 불러오지_못해도_닫는다() {
        node.down = true
        show()
        await("다시 시도")
        click("로그인하지 않을게요")
        assertEquals("closed", dismissed())
    }

    @Test
    fun 접근이_꺼져_있어도_닫는다() {
        makeKey()
        runBlocking { assertNull(vault.turnOff()) }
        show()
        awaitField("비밀번호")
        click("로그인하지 않을게요")
        assertEquals("closed", dismissed())
    }

    @Test
    fun 접은_카드에는_칸이_없고_닫는_길만_남는다() {
        makeKey()
        show()
        awaitField("비밀번호")
        clickIcon("접기")
        rule.onNodeWithContentDescription("비밀번호").assertDoesNotExist()
        rule.onNodeWithText("로그인").assertDoesNotExist()
        rule.onNodeWithText("로그인 정보를 모르겠어요").assertExists()
        click("로그인하지 않을게요")
        assertEquals("closed", dismissed())
    }

    @Test
    fun 아이디를_모르겠어요는_서버가_알_때만_보이고_what_을_싣는다() {
        makeKey()
        server.on("GET", "/v1/features", """{"vaultForgotId":true}""")
        show()
        // 양식이 뜨면 카드가 길어져 목록이 옮겨진다. 뜬 뒤에 누른다.
        awaitField("비밀번호")
        click("로그인 정보를 모르겠어요")
        click("아이디를 모르겠어요")
        assertEquals("forgot", dismissed())
        assertEquals("username", node.sent("POST", "/v1/vault/requests/req-1/dismiss").single().getValue("what").jsonPrimitive.content)
    }

    @Test
    fun 옛_서버에는_아이디를_모르겠어요가_없다() {
        makeKey()
        show()
        // 양식이 뜨면 카드가 길어져 목록이 옮겨진다. 뜬 뒤에 누른다.
        awaitField("비밀번호")
        click("로그인 정보를 모르겠어요")
        await("비밀번호를 모르겠어요")
        rule.onNodeWithText("아이디를 모르겠어요").assertDoesNotExist()
    }

    @Test
    fun 접었다_펴고_탭을_오가도_값이_남는다() {
        makeKey()
        show()
        type("아이디, 이메일 또는 전화번호", "fake-user")
        type("비밀번호", "fake-password-000")
        clickIcon("접기")
        rule.onNodeWithText("나의 피클").performClick()
        rule.onNodeWithText("채팅").performClick()
        clickIcon("펼치기")
        awaitField("비밀번호")
        assertEquals("fake-user", value("아이디, 이메일 또는 전화번호"))
        assertEquals("fake-password-000".length, value("비밀번호").length)
    }

    @Test
    fun 로그아웃하면_넣던_값이_비워진다() {
        makeKey()
        show()
        type("아이디, 이메일 또는 전화번호", "fake-user")
        type("비밀번호", "fake-password-000")
        home = false
        rule.waitForIdle()
        home = true
        awaitField("비밀번호")
        assertEquals("", value("아이디, 이메일 또는 전화번호"))
        assertEquals("", value("비밀번호"))
    }

    @Test
    fun 눈_버튼으로_보여도_고르기_복사와_키보드_학습은_막혀_있다() {
        makeKey()
        show()
        type("비밀번호", "fake-password-000")
        assertNotEquals("fake-password-000", value("비밀번호"))
        clickIcon("비밀번호 보기")
        assertEquals("fake-password-000", value("비밀번호"))
        val field = rule.onNodeWithContentDescription("비밀번호")
        field.performClick()
        field.performTextInputSelection(TextRange(0, 4))
        field.assert(SemanticsMatcher("고른 글이 없다") { it.config[SemanticsProperties.TextSelectionRange].collapsed })
        field.assert(SemanticsMatcher("복사·잘라내기가 없다") { SemanticsActions.CopyText !in it.config && SemanticsActions.CutText !in it.config })
        val info = EditorInfo()
        rule.runOnUiThread { (field.fetchSemanticsNode().root as ViewRootForTest).view.onCreateInputConnection(info) }
        assertTrue(info.imeOptions and EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING != 0)
        assertEquals(android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD, info.inputType and android.text.InputType.TYPE_MASK_VARIATION)
        clickIcon("비밀번호 숨기기")
        assertNotEquals("fake-password-000", value("비밀번호"))
    }

    @Test
    fun 목록의_서비스는_이름과_전체_호스트를_보인다() {
        makeKey()
        show("accounts.google.com")
        await("Google 로그인")
        rule.onNodeWithText("accounts.google.com").assertExists()
    }

    @Test
    fun 맨_위_호스트가_다르면_이름_대신_거쳐_온_곳을_보인다() {
        makeKey()
        show("accounts.google.com", ""","topHost":"shop.example"""")
        await("accounts.google.com 로그인")
        rule.onNodeWithText("shop.example 를 거쳐 accounts.google.com").assertExists()
        rule.onNodeWithText("Google 로그인").assertDoesNotExist()
    }

    @Test
    fun 닮은_호스트에는_이름을_붙이지_않는다() {
        for (host in listOf("accounts.google.com.evil.example", "evil.accounts.google.com", "accounts-google.com", "google.com")) {
            assertNull(host, loginService(host, null))
        }
        assertEquals("Google", loginService("www.accounts.google.com", null)?.name)
        assertNull(loginService("accounts.google.com", "shop.example"))
    }

    /** 서버와 같이 보는 목록. */
    @Test
    fun 서비스_목록은_공용_파일과_같다() {
        val shared = Json.parseToJsonElement(File(fixtures, "login-services.json").readText()).jsonObject.getValue("services").jsonArray.map { item ->
            val o = item.jsonObject
            Triple(o.getValue("host").jsonPrimitive.content, o.getValue("name").jsonPrimitive.content, o.getValue("color").jsonPrimitive.content.drop(1).toLong(16))
        }
        assertEquals(shared, LOGIN_SERVICES.map { (host, s) -> Triple(host, s.name, s.rgb) })
        // 글자 원의 흰 글자 대비 4.5:1.
        for ((host, _, rgb) in shared) {
            val (r, g, b) = listOf(16, 8, 0).map { shift ->
                val c = ((rgb shr shift) and 0xFF) / 255.0
                if (c <= 0.03928) c / 12.92 else Math.pow((c + 0.055) / 1.055, 2.4)
            }
            assertTrue(host, 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) >= 4.5)
        }
    }

    @Test
    fun 채팅이_닫은_카드는_결과_줄만_보인다() {
        makeKey()
        show(extra = ""","status":"closed","doneText":"닫음"""")
        await("닫음")
        rule.onNodeWithText("로그인하지 않을게요").assertDoesNotExist()
        rule.onNodeWithContentDescription("접기").assertDoesNotExist()
    }
}

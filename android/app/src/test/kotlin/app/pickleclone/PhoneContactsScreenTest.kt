package app.pickleclone

import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.Contact
import app.pickleclone.protocol.LinkedPhonebook
import app.pickleclone.protocol.PhonebookAccess
import app.pickleclone.protocol.PhonebookAsk
import app.pickleclone.protocol.PhonebookNumber
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.StoredSession
import app.pickleclone.push.PushNotifier
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.LocalNotifier
import app.pickleclone.ui.MyTab
import app.pickleclone.ui.NotificationSetting
import app.pickleclone.ui.PermissionUi
import app.pickleclone.ui.peer.ContactsUi
import app.pickleclone.ui.peer.LocalContacts
import app.pickleclone.ui.peer.PhonebookUi
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveUi
import kotlinx.coroutines.flow.MutableSharedFlow
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** 연락처의 번호 연결 화면(명세 17 §6·§7). */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "+w360dp-h800dp-xhdpi")
class PhoneContactsScreenTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val server = FakeServer()
    private val harness = Harness(server).also { it.store.save(StoredSession("access", "refresh", "u1")) }
    private val proactive = ProactiveServer(harness.api, harness.sessions, MutableSharedFlow<ServerEvent.Proactive>(extraBufferCapacity = 4))
    private val mum = Contact(
        "c1", "민지피클", "stranger", fromPhonebook = true,
        phonebook = LinkedPhonebook("엄마", listOf(PhonebookNumber("01000000000")), listOf("e1")),
    )
    private val contacts = FakeContacts(listOf(mum, Contact("c2", "철수", "close")))

    @After
    fun down() = server.shutdown()

    private fun verified(number: String?) =
        server.on("GET", VERIFIED, """{"number":${number?.let { "\"$it\"" }},"discoverable":true,"delivery":"log"}""")

    private fun show(content: @Composable () -> Unit) {
        val ui = ContactsUi(contacts, "https://pickle.example.test", phonebook = PhonebookUi(FakePhonebook(), FakePhone(PhonebookAccess.None)))
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(
                    LocalContacts provides ui,
                    LocalProactive provides ProactiveUi(server = proactive),
                    LocalNotifier provides PushNotifier(RuntimeEnvironment.getApplication()),
                ) { content() }
            }
        }
    }

    private fun contactsTab() {
        show { ChatHomeScreen("콩이", ChatState(), {}, { _, _ -> }, {}) }
        tap("연락처")
        await("철수")
    }

    private fun myTab(page: String) = show { MyTab({}, { emptyList() }, NotificationSetting(), "콩이", PermissionUi(), onTalk = {}, startPage = page) }

    private fun await(text: String) = rule.waitUntil(5_000) {
        rule.waitForIdle()
        rule.onAllNodes(hasText(text, substring = true)).fetchSemanticsNodes().isNotEmpty()
    }

    private fun awaitVerified() = rule.waitUntil(5_000) {
        rule.waitForIdle()
        server.requests.any { it.path == VERIFIED }
    }

    private fun tap(text: String) = rule.onNodeWithText(text).performClick()
    private fun scrollTap(text: String) = rule.onNodeWithText(text).performScrollTo().performClick()
    private fun absent(text: String) = rule.onNodeWithText(text, substring = true).assertDoesNotExist()

    @Test
    fun `꺼 둔 서버는 연락처와 기본 공개 범위가 그대로다`() {
        contacts.list = listOf(Contact("c2", "철수", "close"))
        contactsTab()
        awaitVerified()
        absent("번호를 인증하면")
        rule.onNodeWithText("피클").assertDoesNotExist()
        tap("연락처 추가")
        scrollTap("주소록 연결하기")
        await("동의하고 연결")
        absent("번호를 인증하면")
    }

    @Test
    fun `꺼 둔 서버는 주소록에서 온 사람 줄이 없다`() {
        contacts.list = listOf(Contact("c2", "철수", "close"))
        myTab("Sharing")
        await("초대로 이어진 사람")
        awaitVerified()
        absent("주소록에서 온 사람")
    }

    @Test
    fun `이어진 연락처는 주소록 이름 한 줄이고 상세에서 아니라고 한다`() {
        verified("01000000000")
        contactsTab()
        await("엄마")
        assertEquals(1, rule.onAllNodes(hasText("엄마")).fetchSemanticsNodes().size)
        rule.onNodeWithText("민지피클").assertDoesNotExist()
        rule.onNodeWithText("피클", useUnmergedTree = true).assertExists()
        absent("번호를 인증하면")
        tap("엄마")
        await("01000000000")
        scrollTap("삭제")
        await("주소록에서 불러온 번호도 함께 지워요.")
        tap("취소")
        scrollTap("이 사람이 아니에요")
        await("다시 잇지 않아요")
        tap("확인")
        await("철수")
        assertEquals(listOf("unlink c1"), contacts.calls)
    }

    @Test
    fun `확인받는 연결을 잇거나 거절한다`() {
        verified("01000000000")
        contacts.asks = listOf(PhonebookAsk("k1", "아빠", "other_account"), PhonebookAsk("k2", "영희", "seen_before"))
        contactsTab()
        await("아빠 님 번호의 다른 계정이 있어요. 이어 드릴까요?")
        rule.onNodeWithText("영희 님을 피클 연락처에 다시 넣을까요?").assertExists()
        rule.onAllNodes(hasText("잇기")).onFirst().performClick()
        rule.waitUntil(5_000) { rule.waitForIdle(); contacts.asks.size == 1 }
        await("영희")
        rule.onAllNodes(hasText("아니요")).onLast().performClick()
        rule.waitUntil(5_000) { rule.waitForIdle(); contacts.asks.isEmpty() }
        assertEquals(listOf("ask k1 true", "ask k2 false"), contacts.calls)
    }

    @Test
    fun `인증하지 않은 계정에는 인증을 안내한다`() {
        verified(null)
        contactsTab()
        await("번호를 인증하면 피클 쓰는 사람을 찾아요")
        tap("연락처 추가")
        scrollTap("주소록 연결하기")
        await("번호를 인증하면 피클 쓰는 사람을 찾아요")
        scrollTap("인증하기")
        await("인증 코드 받기")
    }

    @Test
    fun `주소록에서 온 사람의 기본 공개 범위를 정하고 골라 옮긴다`() {
        verified("01000000000")
        myTab("Sharing")
        await("초대로 이어진 사람")
        await("주소록에서 온 사람")
        scrollTap("주소록에서 온 사람")
        rule.onAllNodes(hasText("친한 사이")).onLast().performClick()
        rule.waitUntil(5_000) { rule.waitForIdle(); contacts.phonebookLevel == "close" }
        scrollTap("옮기기")
        // 고르기의 첫 줄.
        rule.onAllNodes(hasText("주소록에서 온 사람")).onFirst().performScrollTo().performClick()
        rule.onAllNodes(isToggleable().and(hasText("엄마"))).onFirst().assertIsOn()
    }

    /** 그림은 폴더를 줄 때만 남긴다. */
    private fun shot(name: String) {
        val dir = System.getProperty("pickle.screenshotDir").orEmpty()
        if (dir.isEmpty()) return
        rule.waitForIdle()
        java.io.File(dir).mkdirs()
        java.io.File(dir, "$name.png").outputStream().use { val view = rule.activity.window.decorView
            val bitmap = android.graphics.Bitmap.createBitmap(view.width, view.height, android.graphics.Bitmap.Config.ARGB_8888)
            view.draw(android.graphics.Canvas(bitmap))
            bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test
    @Config(qualifiers = "+en-w320dp-h640dp-night", fontScale = 2f)
    fun `큰 글씨 다크 영어에서도 묻는 줄과 상세의 끝까지 닿는다`() {
        verified("01000000000")
        contacts.asks = listOf(PhonebookAsk("k1", "아빠", "other_account"))
        show { ChatHomeScreen("콩이", ChatState(), {}, { _, _ -> }, {}) }
        tap("Contacts")
        await("another account")
        rule.onNodeWithText("Link").assertIsDisplayed()
        rule.onNodeWithText("No").assertIsDisplayed()
        shot("contacts-large")
        rule.onNode(hasScrollToNodeAction()).performScrollToNode(hasText("엄마"))
        shot("contacts-large-row")
        tap("엄마")
        await("01000000000")
        shot("contact-detail-large")
        rule.onNodeWithText("Not this person").performScrollTo().assertIsDisplayed()
    }

    private companion object {
        const val VERIFIED = "/v1/me/verified-phone"
    }
}

package app.pickleclone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ChatSearch
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.ContactTalks
import app.pickleclone.protocol.ContactsService
import app.pickleclone.protocol.Conversation
import app.pickleclone.protocol.Conversations
import app.pickleclone.protocol.PeerErrand
import app.pickleclone.protocol.PeerMessage
import app.pickleclone.protocol.SearchDay
import app.pickleclone.protocol.SearchDays
import app.pickleclone.protocol.SearchHit
import app.pickleclone.protocol.SearchPage
import app.pickleclone.ui.AppTab
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.Display
import app.pickleclone.ui.DisplayStore
import app.pickleclone.ui.FOUND_BUBBLE_TAG
import app.pickleclone.ui.LocalDisplay
import app.pickleclone.ui.SIDE_MENU_TAG
import app.pickleclone.ui.peer.ContactsUi
import app.pickleclone.ui.peer.LocalContacts
import app.pickleclone.ui.peer.PeerTalkHost
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

private class MenuTalks(contacts: FakeContacts) : ContactsService by contacts, ContactTalks {
    var items = emptyList<Conversation>()
    var older = emptyList<Conversation>()
    var reads = 0
    override suspend fun groups() = ApiResult.Ok(emptyList<app.pickleclone.protocol.ContactGroup>())
    override suspend fun createGroup(name: String) = ApiResult.Failure(500, null)
    override suspend fun updateGroup(id: String, name: String?, contactIds: List<String>?) = ApiResult.Ok(Unit)
    override suspend fun deleteGroup(id: String) = ApiResult.Ok(Unit)
    override suspend fun addContact(contactId: String, level: String, groupIds: List<String>) = ApiResult.Ok(Unit)
    override suspend fun conversations(archived: Boolean, before: String?) = ApiResult.Ok(
        when {
            archived -> Conversations(emptyList())
            before != null -> Conversations(older)
            else -> Conversations(items, "n".takeIf { older.isNotEmpty() })
        },
    ).also { reads++ }
    override suspend fun renameConversation(item: Conversation, title: String) = ApiResult.Ok(Unit)
    override suspend fun archiveConversation(item: Conversation, archived: Boolean) = ApiResult.Ok(Unit)
    override suspend fun deleteConversation(item: Conversation) = ApiResult.Ok(Unit)
}

/** 명세 21 §16.4: 왼쪽 메뉴, 아래 탭 순서, 검색에서 들어간 대화. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "ko-rKR-w411dp-h891dp")
class SideMenuTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val talks = MenuTalks(FakeContacts())
    private val stored = mutableMapOf<String, String>()
    private val display = Display(object : DisplayStore {
        override fun get(key: String) = stored[key]

        override fun put(key: String, value: String) {
            stored[key] = value
        }
    })

    private fun peer(n: Int) = SearchHit("peer", "2026-01-0${n}T00:00:00Z", "약속 $n", from = "peer", errandId = "e1", contactName = "민수", n = n)

    private val search = object : ChatSearch {
        val words = mutableListOf<String>()
        override suspend fun search(query: String, cursor: String?): ApiResult<SearchPage> {
            words += query
            return ApiResult.Ok(SearchPage(listOf(peer(2), SearchHit("chat", "2026-01-01T00:00:00Z", "약속 채팅", seq = 1), peer(1))))
        }

        override suspend fun searchDays(month: String) = ApiResult.Ok(SearchDays(emptyList()))

        override suspend fun searchDay(date: String) = ApiResult.Ok(SearchDay())
    }

    private val talk = FakePeerTalk().apply {
        errand = PeerErrand("e1", state = "done", contactName = "민수", messages = listOf(PeerMessage(true, "첫 약속", "2026-01-01T00:00:00Z", n = 1), PeerMessage(false, "둘째 약속", "2026-01-02T00:00:00Z", n = 2)))
    }

    private fun show() {
        val ui = ContactsUi(talks, "https://pickle.example.test")
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalContacts provides ui, LocalDisplay provides display) {
                    PeerTalkHost(talk) { ChatHomeScreen("삐뺘", ChatState(loaded = true), {}, { _, _ -> }, {}, find = search) }
                }
            }
        }
    }

    private fun openMenu() = rule.onNodeWithContentDescription("메뉴").performClick()

    private fun inMenu(text: String) = rule.onNode(hasText(text) and hasAnyAncestor(hasTestTag(SIDE_MENU_TAG)))

    @Test
    fun 메뉴에는_탭_줄과_연락처와_검색이_있고_고른_탭으로_간다() {
        show()
        openMenu()
        listOf("기본 채팅", "연락처", "둘러보기", "보관함", "나의 피클", "추가 대화", "검색").forEach { inMenu(it).assertExists() }
        inMenu("보관함").performClick()
        rule.onNodeWithTag(SIDE_MENU_TAG).assertDoesNotExist()
        rule.onNodeWithContentDescription("보관함").assertIsSelected()
    }

    @Test
    fun 아래_탭의_순서를_바꾸면_막대가_따른다() {
        show()
        fun left(name: String) = rule.onNodeWithContentDescription(name).fetchSemanticsNode().positionInRoot.x
        assertTrue(left("채팅") < left("둘러보기"))
        rule.runOnIdle { display.moveTab(AppTab.Explore, -1) }
        rule.waitForIdle()
        assertTrue(left("둘러보기") < left("채팅"))
        assertEquals(AppTab.Explore, display.tabs.first())
    }

    @Test
    fun 추가_대화의_전화는_끝난_모양이나_통화_중을_말한다() {
        talks.items = listOf(
            Conversation("phone", "p1", "식당", at = "2026-01-01T00:00:00Z", outcome = "no_answer"),
            Conversation("phone", "p2", "치과", at = "2026-01-01T00:00:00Z", outcome = "declined"),
            Conversation("phone", "p3", "세탁소", at = "2026-01-01T00:00:00Z", active = true),
        )
        show()
        openMenu()
        inMenu("식당").assertExists()
        rule.onNodeWithText("응답 없음", substring = true).assertExists()
        rule.onNodeWithText("안 받음", substring = true).assertExists()
        rule.onNodeWithText("통화 중", substring = true).assertExists()
    }

    @Test
    fun 상세에서_돌아오면_추가_대화를_다시_읽는다() {
        talks.items = listOf(Conversation("peer", "e1", "민수", at = "2026-01-01T00:00:00Z"))
        show()
        openMenu()
        inMenu("민수").performClick()
        rule.waitForIdle()
        talks.items = emptyList()
        rule.runOnUiThread { rule.activity.onBackPressedDispatcher.onBackPressed() }
        rule.waitForIdle()
        inMenu("민수").assertDoesNotExist()
        assertEquals(2, talks.reads)
    }

    @Test
    fun 한_글자로_찾고_그_말에서_열어_같은_대화_안에서_이전_다음으로_간다() {
        show()
        openMenu()
        inMenu("검색").performClick()
        rule.onNode(hasSetTextAction() and hasText("찾을 말")).performTextInput("약")
        rule.onNodeWithContentDescription("찾기").performClick()
        rule.waitForIdle()
        assertEquals(listOf("약"), search.words)
        rule.onNodeWithText("약속 2").performClick()
        rule.waitForIdle()
        rule.onNode(hasText("둘째 약속") and hasAnyAncestor(hasTestTag(FOUND_BUBBLE_TAG))).assertExists()
        rule.onNodeWithText("다음 결과").assertIsNotEnabled()
        rule.onNodeWithText("이전 결과").assertIsEnabled().performClick()
        rule.waitForIdle()
        rule.onNode(hasText("첫 약속") and hasAnyAncestor(hasTestTag(FOUND_BUBBLE_TAG))).assertExists()
        rule.onNodeWithText("이전 결과").assertIsNotEnabled()
        rule.onNodeWithText("다음 결과").assertIsEnabled()
    }

    @Test
    fun 더_본_추가_대화는_접었다가_다시_편다() {
        talks.items = listOf(Conversation("errand", "e1", "민수", at = "2026-01-02T00:00:00Z"))
        talks.older = listOf(Conversation("errand", "e2", "영희", at = "2026-01-01T00:00:00Z"))
        show()
        openMenu()
        inMenu("접기").assertDoesNotExist()
        inMenu("더 보기").performScrollTo().performClick()
        inMenu("접기").performScrollTo().performClick()
        inMenu("영희").assertDoesNotExist()
        inMenu("더 보기").performScrollTo().performClick()
        inMenu("영희").assertExists()
    }
}

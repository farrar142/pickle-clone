package app.pickleclone

import app.pickleclone.ui.SIDE_MENU_SCRIM_TAG
import app.pickleclone.ui.SIDE_MENU_TAG
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ChatSearch
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.Contact
import app.pickleclone.protocol.ContactGroup
import app.pickleclone.protocol.ContactTalks
import app.pickleclone.protocol.ContactsService
import app.pickleclone.protocol.Conversation
import app.pickleclone.protocol.Conversations
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.peer.ContactsUi
import app.pickleclone.ui.peer.LocalContacts
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

private class FakeTalks(val contacts: FakeContacts) : ContactsService by contacts, ContactTalks {
    var talks: ApiResult<Conversations> = ApiResult.Ok(Conversations())
    override suspend fun groups() = ApiResult.Ok(listOf(ContactGroup("g1", "동아리", listOf("c1"))))
    override suspend fun createGroup(name: String) = ApiResult.Ok(ContactGroup("g2", name))
    override suspend fun updateGroup(id: String, name: String?, contactIds: List<String>?) = ApiResult.Ok(Unit)
    override suspend fun deleteGroup(id: String) = ApiResult.Ok(Unit)
    override suspend fun addContact(contactId: String, level: String, groupIds: List<String>) = ApiResult.Ok(Unit)
    override suspend fun conversations(archived: Boolean, before: String?) = talks
    override suspend fun renameConversation(item: Conversation, title: String) = ApiResult.Ok(Unit)
    override suspend fun archiveConversation(item: Conversation, archived: Boolean) = ApiResult.Ok(Unit)
    override suspend fun deleteConversation(item: Conversation) = ApiResult.Ok(Unit)
}

/** 명세 16 §9: 그룹 줄, 「부탁하기」, 추가 대화의 열기·빔·실패. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ContactTalksScreenTest {
    @get:Rule
    val rule = createComposeRule()

    private val service = FakeTalks(FakeContacts(listOf(Contact("c1", "민수", "close"), Contact("c2", "지영", "close"))))
    private val sent = mutableListOf<String>()

    private val search = object : ChatSearch {
        override suspend fun search(query: String, cursor: String?) = ApiResult.Failure(500, null)
        override suspend fun searchDays(month: String) = ApiResult.Failure(500, null)
        override suspend fun searchDay(date: String) = ApiResult.Failure(500, null)
    }

    private fun show() {
        val ui = ContactsUi(service, "https://pickle.example.test")
        rule.setContent {
            PickleTheme { CompositionLocalProvider(LocalContacts provides ui) { ChatHomeScreen("삐뺘", ChatState(), { sent += it }, { _, _ -> }, {}, find = search) } }
        }
    }

    private fun tap(text: String) = rule.onNodeWithText(text).performClick()

    @Test
    fun 그룹으로_거르고_부탁하기는_내_말로_보낸다() {
        show()
        rule.tab("연락처")
        rule.onNodeWithText("지영").assertExists()
        tap("동아리")
        rule.onNodeWithText("지영").assertDoesNotExist()
        tap("민수")
        tap("삐뺘한테 부탁하기")
        rule.waitForIdle()
        assertEquals(listOf("민수 님 관련해서 부탁할 게 있어"), sent)
    }

    @Test
    fun 메뉴의_추가_대화가_비면_그렇게_말한다() {
        show()
        rule.onNodeWithContentDescription("메뉴").performClick()
        rule.onNodeWithText("검색").assertExists()
        rule.onNodeWithText("피클이 다른 피클과 대화하거나 밖에 전화하면 여기에 생겨요").assertExists()
    }

    @Test
    fun 추가_대화를_읽지_못하면_그렇게_말한다() {
        service.talks = ApiResult.Failure(500, null)
        show()
        rule.onNodeWithContentDescription("메뉴").performClick()
        rule.onNodeWithText("불러오지 못했어요").assertExists()
    }

    @Test
    fun 메뉴를_열면_입력칸의_키보드가_내려간다() {
        show()
        rule.onNode(hasSetTextAction()).performClick()
        rule.onNode(hasSetTextAction()).assertIsFocused()
        rule.onNodeWithContentDescription("메뉴").performClick()
        rule.onNodeWithTag(SIDE_MENU_SCRIM_TAG).performSemanticsAction(SemanticsActions.OnClick)
        rule.onNodeWithTag(SIDE_MENU_TAG).assertDoesNotExist()
        rule.onNode(hasSetTextAction()).assertIsNotFocused()
    }
}

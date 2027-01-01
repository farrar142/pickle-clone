package app.pickleclone

import androidx.compose.ui.platform.LocalView
import android.view.View
import android.graphics.Canvas
import android.graphics.Bitmap
import android.app.Application
import android.content.ClipboardManager
import android.content.Intent
import org.junit.Assert.assertNull
import org.robolectric.Shadows.shadowOf
import androidx.test.core.app.ApplicationProvider
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.text.TextLayoutResult
import org.robolectric.annotation.GraphicsMode
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertTrue
import androidx.compose.ui.test.assertIsOff
import app.pickleclone.protocol.PeerRow
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performScrollTo
import kotlinx.coroutines.flow.MutableStateFlow
import app.pickleclone.designsystem.PickleTheme
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.BlockedPerson
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.Contact
import app.pickleclone.protocol.ContactLookup
import app.pickleclone.protocol.Contacts
import app.pickleclone.protocol.ContactsService
import app.pickleclone.protocol.FriendRequest
import app.pickleclone.protocol.FriendBirthday
import app.pickleclone.protocol.FriendSuggestion
import app.pickleclone.protocol.CreatedInviteLink
import app.pickleclone.protocol.InviteLink
import app.pickleclone.protocol.InviteLinks
import app.pickleclone.protocol.ErrandProposal
import app.pickleclone.protocol.ErrandSummary
import app.pickleclone.protocol.Fact
import app.pickleclone.protocol.NeverItem
import app.pickleclone.protocol.PhonebookAsk
import app.pickleclone.protocol.SharingDefaults
import app.pickleclone.ui.BubbleActions
import app.pickleclone.ui.LocalBubbleActions
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.peer.ContactsUi
import app.pickleclone.ui.peer.LocalContacts
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** [missing] 이면 서버에 주소가 아직 없는 때다. */
internal class FakeContacts(var list: List<Contact> = emptyList(), val missing: Boolean = false) : ContactsService {
    val calls = mutableListOf<String>()
    var lookupResult: ApiResult<ContactLookup> = ApiResult.Ok(ContactLookup("콩이", "민지"))
    var appointment = false
    var inviteBlocked: String? = null
    var updateFails = false
    var appointmentCancelled = false

    private fun <T> read(value: T): ApiResult<T> = if (missing) ApiResult.Failure(404, null) else ApiResult.Ok(value)
    private fun done(call: String): ApiResult<Unit> = ApiResult.Ok(Unit).also { calls += call }

    override suspend fun myId() = read("ABCD234567")
    override suspend fun rotateId() = read("WXYZ234567")
    override suspend fun createInviteLink() = ApiResult.Ok(CreatedInviteLink("i1", "https://pickle.example.test/join/AAAABBBBCCCC", "2026-12-30T00:00:00Z")).also { calls += "invite" }
    override suspend fun inviteLinks() = read(InviteLinks(listOf(InviteLink("i1", "active", "2026-12-30T00:00:00Z")), 4, inviteBlocked))
    override suspend fun revokeInviteLink(id: String) = done("revoke $id")
    override suspend fun lookup(contactId: String) = lookupResult
    var asks = emptyList<PhonebookAsk>()
    override suspend fun contacts() = read(Contacts(list, asks = asks))
    override suspend fun add(contactId: String) = done("add $contactId")
    override suspend fun update(id: String, level: String?, note: String?, alias: String?, muted: Boolean?): ApiResult<Unit> {
        if (updateFails) return ApiResult.Failure(500, null)
        list = list.map { if (it.id == id) it.copy(alias = alias ?: it.alias, note = note ?: it.note) else it }
        return done("update $id " + listOfNotNull(level, muted, alias, note).joinToString(" "))
    }
    override suspend fun delete(id: String) = done("delete $id").also { list = list.filterNot { it.id == id } }
    override suspend fun block(contact: String) = done("block $contact")
    override suspend fun blocks() = read(blocked)
    var blocked = emptyList<BlockedPerson>()
    override suspend fun unblock(id: String) = done("unblock $id")
    override suspend fun errands(contact: String) =
        read(if (appointment) listOf(ErrandSummary("e1", "토요일에 볼까", "closed", "agreed", appointmentCancelled)) else emptyList())
    override suspend fun proposals(errandId: String) = read(listOf(ErrandProposal("appointment", cancellable = true, version = 1, rows = listOf(PeerRow("시각", "2030년 12월 26일 (목) 19:00")))))
    var facts = emptyList<Fact>()
    var never = listOf<NeverItem>()
    override suspend fun neverItems() = read(never)
    override suspend fun addNever(text: String, contactId: String?) =
        done(listOfNotNull("never", contactId, text).joinToString(" ")).also { if (contactId == null) never = never + NeverItem("n2", text) }
    var contactNever = listOf<NeverItem>()
    override suspend fun contactNever(contactId: String) = read(contactNever)
    override suspend fun deleteNever(id: String) = done("deleteNever $id").also { never = never.filterNot { it.id == id } }
    override suspend fun facts() = read(facts)
    override suspend fun updateFact(id: String, text: String, category: String, minLevel: String) = done("fact $id")
    override suspend fun deleteFact(id: String) = done("deleteFact $id")
    var inviteLevel = "stranger"
    override suspend fun move(ids: List<String>, level: String): ApiResult<Unit> {
        list = list.map { if (it.id in ids) it.copy(level = level) else it }
        return done("move " + ids.joinToString(",") + " $level")
    }
    var phonebookLevel = "stranger"
    override suspend fun sharingDefaults() = read(SharingDefaults(inviteLevel, phonebookLevel))
    override suspend fun setPhonebookLevel(level: String) = ApiResult.Ok(SharingDefaults(inviteLevel, level)).also { phonebookLevel = level; calls += "phonebook level $level" }
    override suspend fun unlink(id: String) = done("unlink $id").also { list = list.filterNot { it.id == id } }
    override suspend fun answerAsk(id: String, accept: Boolean) = done("ask $id $accept").also { asks = asks.filterNot { it.id == id } }
    var requests = emptyList<FriendRequest>()
    override suspend fun friendRequests() = read(requests)
    var accepted: Contact? = null
    override suspend fun answerFriendRequest(id: String, accept: Boolean): ApiResult<Contact?> =
        ApiResult.Ok(accepted.takeIf { accept }).also { calls += "friend $id $accept"; requests = requests.filterNot { it.id == id } }
    override suspend fun requestFriend(id: String) = done("request $id").also { list = list.map { if (it.id == id) it.copy(friend = "pending") else it } }
    var birthdayList = emptyList<FriendBirthday>()
    override suspend fun birthdays() = read(birthdayList)
    var suggested = emptyList<FriendSuggestion>()
    override suspend fun suggestions() = read(suggested)
    override suspend fun addSuggestion(id: String) = done("suggestion add $id").also { suggested = suggested.filterNot { it.id == id } }
    override suspend fun dismissSuggestion(id: String) = done("suggestion skip $id").also { suggested = suggested.filterNot { it.id == id } }
    override suspend fun setSuggestMe(on: Boolean) = ApiResult.Ok(SharingDefaults(inviteLevel, suggestMe = on)).also { calls += "suggest $on" }
    override suspend fun setBirthdayVisible(on: Boolean) = ApiResult.Ok(SharingDefaults(inviteLevel, birthdayVisible = on)).also { calls += "birthday $on" }
    override suspend fun setInviteLevel(level: String) = ApiResult.Ok(SharingDefaults(level)).also { inviteLevel = level; calls += "invite level $level" }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ContactsScreenTest {
    @get:Rule
    val rule = createComposeRule()

    private val pending = MutableStateFlow<String?>(null)
    private lateinit var window: View

    private fun show(service: ContactsService, chat: ChatState = ChatState()) {
        val ui = ContactsUi(service, "https://pickle.example.test", pendingContact = pending, onContactLinkShown = { pending.value = null })
        rule.setContent {
            window = LocalView.current.rootView
            // 말풍선 메뉴는 앱 화면이 주는 동작이 있어야 열린다.
            PickleTheme { CompositionLocalProvider(LocalContacts provides ui, LocalBubbleActions provides BubbleActions()) { ChatHomeScreen("삐뺘", chat, {}, { _, _ -> }, {}) } }
        }
    }

    private fun tap(text: String) = rule.onNodeWithText(text).performClick()

    @Test
    @Config(qualifiers = "+w320dp-h640dp-night", fontScale = 2f)
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun 큰_글씨_좁은_화면에서_내_ID는_잘리지_않고_한_줄이다() {
        show(FakeContacts())
        rule.tab("연락처")
        tap("연락처 추가")
        val layouts = mutableListOf<TextLayoutResult>()
        rule.onNodeWithText("ABCD234567").performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layouts) }
        assertEquals(1, layouts.single().lineCount)
        assertTrue(!layouts.single().hasVisualOverflow)
    }

    @Test
    fun 공개_범위에서_더_넓게_옮기면_확인을_받고_옮긴다() {
        val service = FakeContacts(listOf(Contact("c1", "민수", "stranger"), Contact("c2", "지은", "close")))
        show(service)
        rule.tab("나의 피클")
        rule.onNodeWithText("정보 공개 범위 설정").performScrollTo().performClick()
        rule.onNodeWithText("처음 보는 사이 1명").assertExists()
        // 단계마다의 「추가하기」 중 친한 사이의 것.
        rule.onAllNodesWithText("추가하기")[2].performScrollTo().performClick()
        rule.onNodeWithText("지은").assertDoesNotExist()
        tap("민수")
        tap("추가하기")
        rule.onNodeWithText("1명에게 더 많이 알려 줘요").assertExists()
        assertTrue(service.calls.none { it.startsWith("move") })
        tap("확인")
        rule.waitForIdle()
        assertEquals("move c1 close", service.calls.last { it.startsWith("move") })
        rule.onNodeWithText("친한 사이 2명").assertExists()
    }

    @Test
    fun 서버에_주소가_없으면_준비_중이고_새_줄이_없다() {
        show(FakeContacts(missing = true))
        rule.tab("연락처")
        rule.onNodeWithText("준비 중이에요").assertExists()
        rule.onNodeWithText("연락처 추가").assertDoesNotExist()
        rule.tab("나의 피클")
        rule.onNodeWithText("말하지 않는 것").assertDoesNotExist()
        rule.onNodeWithText("피클이 아는 것").assertDoesNotExist()
        rule.onNodeWithText("차단한 사람").assertIsNotEnabled()
    }

    @Test
    fun 빈_목록의_안내와_추가_버튼은_위쪽에_모인다() {
        show(FakeContacts())
        rule.tab("연락처")
        val text = rule.onNodeWithText("아직 연락처가 없어요").getUnclippedBoundsInRoot()
        val add = rule.onNodeWithText("연락처 추가").getUnclippedBoundsInRoot()
        val gap = add.top - text.bottom
        assertTrue("안내와 버튼 사이 $gap", gap < 64.dp)
    }

    @Test
    fun 받은_친구_요청은_연락처_맨_위에서_수락하거나_거절한다() {
        val service = FakeContacts(listOf(Contact("c1", "민수", "stranger")))
        service.requests = listOf(FriendRequest("r1", "지은"), FriendRequest("r2", "하늘"))
        show(service)
        rule.tab("연락처")
        val asked = rule.onNodeWithText("지은 님이 친구가 되고 싶어 해요").getUnclippedBoundsInRoot()
        assertTrue(asked.top < rule.onNodeWithText("민수").getUnclippedBoundsInRoot().top)
        rule.onAllNodesWithText("수락")[0].performClick()
        rule.waitForIdle()
        tap("거절")
        rule.waitForIdle()
        assertEquals(listOf("friend r1 true", "friend r2 false"), service.calls)
        rule.onNodeWithText("지은 님이 친구가 되고 싶어 해요").assertDoesNotExist()
    }

    @Test
    fun 친구가_아닌_상대는_안내와_요청_보내기를_보이고_보내면_기다리는_중이_된다() {
        val service = FakeContacts(listOf(Contact("c1", "민수", "stranger", friend = "none")))
        show(service)
        rule.tab("연락처")
        rule.onNodeWithText("친구가 아니에요", substring = true).assertExists()
        tap("민수")
        tap("친구 요청 보내기")
        rule.waitForIdle()
        rule.onNodeWithText("친구 요청을 보내고 기다리는 중이에요").assertExists()
        rule.onNodeWithText("친구 요청 보내기").assertDoesNotExist()
        assertEquals(listOf("request c1"), service.calls)
        back()
        rule.onNodeWithText("기다리는 중", substring = true).assertExists()
    }

    @Test
    fun 친구_요청을_수락하면_그_자리에서_부탁하기가_나온다() {
        val service = FakeContacts()
        service.requests = listOf(FriendRequest("r1", "지은"))
        service.accepted = Contact("c9", "지은", "stranger")
        show(service)
        rule.tab("연락처")
        tap("수락")
        rule.waitForIdle()
        rule.onNodeWithText("지은 님과 친구가 됐어요").assertExists()
        rule.onNodeWithText("부탁하기", substring = true).assertExists()
    }

    @Test
    fun 친구_생일을_목록으로_본다() {
        val service = FakeContacts(listOf(Contact("c1", "민수", "stranger")))
        service.birthdayList = listOf(FriendBirthday("c1", "민수", 3, 14))
        show(service)
        rule.tab("연락처")
        tap("친구 생일")
        rule.waitForIdle()
        rule.onNodeWithText("3월 14일", substring = true).assertExists()
    }

    @Test
    fun 추천_친구는_추가하거나_넘긴다() {
        val service = FakeContacts(listOf(Contact("c1", "민수", "stranger")))
        service.suggested = listOf(FriendSuggestion("u1", "하늘", 2), FriendSuggestion("u2", "보라", 1))
        show(service)
        rule.tab("연락처")
        rule.onNodeWithText("함께 아는 친구 2명").assertExists()
        rule.onAllNodesWithText("넘기기")[0].performScrollTo().performClick()
        rule.waitForIdle()
        rule.onNodeWithText("하늘").assertDoesNotExist()
        rule.onAllNodesWithText("연락처에 추가")[0].performScrollTo().performClick()
        rule.waitForIdle()
        assertEquals(listOf("suggestion skip u1", "suggestion add u2"), service.calls)
    }

    @Test
    fun 연락처가_없으면_친구가_되면_좋은_점을_안내한다() {
        show(FakeContacts())
        rule.tab("연락처")
        rule.onNodeWithText("친구가 되면").assertExists()
        rule.onNodeWithText("친구 생일을 챙길 수 있어요").assertExists()
    }

    @Test
    fun 빈_상대_ID_칸에_안내_글이_있다() {
        show(FakeContacts())
        rule.tab("연락처")
        tap("연락처 추가")
        rule.onNodeWithContentDescription("상대 ID").assertTextContains("상대 ID")
    }

    @Test
    fun 빈_상태_문구() {
        show(FakeContacts())
        rule.tab("연락처")
        rule.onNodeWithText("아직 연락처가 없어요").assertExists()
        rule.tab("나의 피클")
        for ((row, empty) in listOf(
            "말하지 않는 것" to "누구에게도 말하지 않을 것을 적어 두세요",
            "피클이 아는 것" to "아직 아는 것이 없어요",
            "차단한 사람" to "차단한 사람이 없어요",
        )) {
            rule.onNodeWithText(row).performScrollTo().performClick()
            rule.onNodeWithText(empty).assertExists()
            rule.onNodeWithContentDescription("뒤로").performClick()
        }
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun 초대_링크를_만들고_취소한다() {
        val service = FakeContacts()
        show(service)
        rule.tab("연락처")
        tap("연락처 추가")
        rule.onNodeWithText("초대 링크 만들기").performScrollTo().performClick()
        rule.onNodeWithText("남은 초대 4").assertExists()
        tap("초대 링크 만들기")
        rule.onNodeWithText("피클에서 친구해요").assertExists()
        val link = "https://pickle.example.test/join/AAAABBBBCCCC"
        val app = shadowOf(ApplicationProvider.getApplicationContext<Application>())
        // 만들기만 해서는 아무 데도 보내지 않는다.
        assertNull(app.nextStartedActivity)
        rule.onNodeWithText("메신저").performScrollTo()
        // 카드를 한 번 그려야 그림이 된다.
        rule.runOnIdle { window.draw(Canvas(Bitmap.createBitmap(window.width, window.height, Bitmap.Config.ARGB_8888))) }
        rule.onNodeWithText("메신저").performClick()
        rule.waitForIdle()
        val shared = app.nextStartedActivity.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)!!
        assertEquals("피클에서 친구해요 $link", shared.getStringExtra(Intent.EXTRA_TEXT))
        for ((button, pkg) in listOf("카카오톡" to "com.kakao.talk", "LINE" to "jp.naver.line.android")) {
            rule.onNodeWithText(button).performScrollTo().performClick()
            rule.waitForIdle()
            val direct = app.nextStartedActivity
            assertEquals(pkg, direct.`package`)
            assertEquals("image/png", direct.type)
            assertTrue(direct.hasExtra(Intent.EXTRA_STREAM))
            assertEquals("피클에서 친구해요 $link", direct.getStringExtra(Intent.EXTRA_TEXT))
        }
        rule.onNodeWithText("문자").performScrollTo().performClick()
        val sms = app.nextStartedActivity
        assertEquals("smsto:", sms.data.toString())
        assertEquals("피클에서 친구해요 $link", sms.getStringExtra("sms_body"))
        rule.onNodeWithText("Threads").performScrollTo().performClick()
        val threads = app.nextStartedActivity.data!!
        assertEquals("www.threads.com/intent/post", threads.host + threads.path)
        assertEquals("피클에서 친구해요 $link", threads.getQueryParameter("text"))
        rule.onNodeWithText("링크 복사").performScrollTo().performClick()
        rule.onNodeWithText("복사됨").assertExists()
        val clipboard = ApplicationProvider.getApplicationContext<Application>().getSystemService(ClipboardManager::class.java)
        assertEquals(link, clipboard.primaryClip!!.getItemAt(0).text.toString())
        rule.onNodeWithText("취소").performScrollTo().performClick()
        assertEquals(listOf("invite", "revoke i1"), service.calls)
    }

    @Test
    fun 연락처에_없는_사람의_답에는_초대_링크_버튼이_붙는다() {
        val service = FakeContacts()
        val body = JsonObject(mapOf("text" to JsonPrimitive("연락처에 없는 분이에요"), "invite" to JsonPrimitive(true)))
        show(service, ChatState(items = listOf(ChatItem("m:1", "1", null, "pickle", "text", body, 1))))
        tap("초대 링크 만들기")
        assertEquals(listOf("invite"), service.calls)
    }

    @Test
    fun 말풍선에서_그_상대나_고른_사람에게_말하지_않기를_정한다() {
        val service = FakeContacts(listOf(Contact("c1", "민수", "close")))
        val peer = JsonObject(mapOf("contactId" to JsonPrimitive("c1"), "name" to JsonPrimitive("민수")))
        val errand = JsonObject(mapOf("text" to JsonPrimitive("민수님 답이 왔어요"), "errandId" to JsonPrimitive("e1"), "peer" to peer))
        val plain = JsonObject(mapOf("text" to JsonPrimitive("이직 준비 중이야")))
        show(service, ChatState(items = listOf(ChatItem("m:1", "1", null, "pickle", "text", errand, 1), ChatItem("m:2", "2", null, "user", "text", plain, 2))))
        rule.onNodeWithText("민수님 답이 왔어요").performSemanticsAction(SemanticsActions.OnLongClick)
        tap("민수에게 말하지 않기")
        rule.onNodeWithText("말하지 않는 것에 넣었어요").assertExists()
        tap("확인")
        rule.onNodeWithText("이직 준비 중이야").performSemanticsAction(SemanticsActions.OnLongClick)
        tap("특정 사람에게 말하지 않기")
        tap("민수")
        rule.waitForIdle()
        assertEquals(listOf("never c1 민수님 답이 왔어요", "never c1 이직 준비 중이야"), service.calls)
    }

    @Test
    fun 링크로_오면_추가_확인을_띄우고_추가한다() {
        val service = FakeContacts()
        show(service)
        pending.value = "ABCD234567"
        rule.onNodeWithText("콩이").assertExists()
        rule.onNodeWithText("민지").assertExists()
        tap("추가")
        rule.onNodeWithText("아직 연락처가 없어요").assertExists()
        assertEquals(listOf("add ABCD234567"), service.calls)
    }

    @Test
    fun 없는_ID_와_내_ID() {
        val service = FakeContacts().apply { lookupResult = ApiResult.Failure(404, null) }
        show(service)
        pending.value = "ABCD234567"
        rule.onNodeWithText("찾을 수 없는 ID예요").assertExists()
        service.lookupResult = ApiResult.Failure(400, null)
        pending.value = "WXYZ234567"
        rule.onNodeWithText("내 ID 예요").assertExists()
    }

    @Test
    fun 취소한_약속은_용건_목록에서_확정이_아니다() {
        val service = FakeContacts(listOf(Contact("c1", "민지", "stranger"))).apply { appointment = true; appointmentCancelled = true }
        show(service)
        rule.tab("연락처")
        tap("민지")
        rule.onNodeWithText("취소한 약속").assertExists()
        rule.onNodeWithText("확정").assertDoesNotExist()
    }

    @Test
    fun 삭제는_확인을_거치고_확정한_약속을_알린다() {
        val service = FakeContacts(listOf(Contact("c1", "민지", "stranger"))).apply { appointment = true }
        show(service)
        rule.tab("연락처")
        tap("민지")
        rule.onNodeWithText("확정 · 2030년 12월 26일 19:00").assertExists()
        rule.onNodeWithText("삭제").performScrollTo().performClick()
        rule.onNodeWithText("민지님을 삭제할까요?").assertExists()
        rule.onNodeWithText("연락처에서 사라지고 내 피클이 민지님에게 답하지 않아요. 다시 추가할 수 있어요.", substring = true).assertExists()
        rule.onNodeWithText("취소하려면 먼저 용건 「토요일에 볼까」에서 「약속 취소」를 누르세요.", substring = true).assertExists()
        assertEquals(emptyList<String>(), service.calls)
        rule.onAllNodesWithText("삭제")[rule.onAllNodesWithText("삭제").fetchSemanticsNodes().lastIndex].performClick()
        rule.onNodeWithText("아직 연락처가 없어요").assertExists()
        assertEquals(listOf("delete c1"), service.calls)
    }

    private val two = listOf(Contact("c1", "민지", "stranger"), Contact("c2", "지수", "close"))

    @Test
    fun 차단은_다시_추가해야_한다고_말한_뒤에_푼다() {
        val service = FakeContacts().apply { blocked = listOf(BlockedPerson("b1", "지수")) }
        show(service)
        rule.tab("나의 피클")
        rule.onNodeWithText("차단한 사람").performScrollTo().performClick()
        rule.onNodeWithText("차단 풀기").performClick()
        rule.onNodeWithText("풀어도 연락처에는 다시 추가해야 해요.").assertExists()
        assertEquals(emptyList<String>(), service.calls)
        rule.onAllNodesWithText("차단 풀기")[1].performClick()
        rule.waitForIdle()
        assertEquals(listOf("unblock b1"), service.calls)
    }

    private fun openDetail(service: FakeContacts) {
        show(service)
        rule.tab("연락처")
        tap("민지")
    }

    private fun type(field: String, next: String) = rule.onNodeWithContentDescription(field).performTextReplacement(next)

    private fun back() = rule.onNodeWithContentDescription("뒤로").performClick()

    @Test
    fun 별명은_저장_버튼_없이_뒤로_가면_저장된다() {
        val service = FakeContacts(two)
        openDetail(service)
        type("별명", "민지 언니")
        rule.onNodeWithText("저장").assertIsNotEnabled()
        back()
        rule.onNodeWithText("민지 언니").assertExists()
        assertEquals(listOf("update c1 민지 언니"), service.calls)
    }

    @Test
    fun 당부_문구는_저장을_눌러야_저장된다() {
        val service = FakeContacts(two)
        openDetail(service)
        type("삐뺘에게 별도의 당부 사항", "존댓말")
        rule.tab("나의 피클")
        rule.onNodeWithText("당부를 저장하지 않았어요").assertExists()
        assertEquals(emptyList<String>(), service.calls)
        tap("고치기")
        rule.onNodeWithText("저장").performScrollTo().performClick()
        rule.waitForIdle()
        assertEquals(listOf("update c1 존댓말"), service.calls)
    }

    @Test
    fun 연락처_상세에_그_사람에게만_말하지_않는_것이_보이고_지운다() {
        val service = FakeContacts(two).apply { contactNever = listOf(NeverItem("n7", "이직 준비")) }
        openDetail(service)
        rule.onNodeWithText("이직 준비").performScrollTo().assertExists()
        // 첫 「삭제」가 이 줄의 것이고 아래의 것은 연락처 삭제다.
        rule.onAllNodesWithText("삭제")[0].performScrollTo().performClick()
        rule.waitForIdle()
        assertEquals(listOf("deleteNever n7"), service.calls)
    }

    @Test
    fun 저장할_수_없는_별명은_까닭을_보이고_머문다() {
        val service = FakeContacts(two)
        openDetail(service)
        for ((typed, reason) in listOf("" to "별명을 적어 주세요", "지수" to "같은 별명의 연락처가 있어요")) {
            type("별명", typed)
            back()
            rule.onAllNodesWithText(reason)[0].assertExists()
            tap("고치기")
            rule.onNodeWithText("삭제").assertExists()
        }
        back()
        tap("버리고 나가기")
        rule.onNodeWithText("민지").assertExists()
        assertEquals(emptyList<String>(), service.calls)
    }

    @Test
    fun 저장에_실패하면_버리지_않고_묻는다() {
        val service = FakeContacts(two).apply { updateFails = true }
        openDetail(service)
        type("별명", "민지 언니")
        rule.tab("채팅")
        rule.onAllNodesWithText("저장하지 못했어요. 다시 시도해 주세요.")[0].assertExists()
        tap("고치기")
        service.updateFails = false
        back()
        assertEquals(listOf("update c1 민지 언니"), service.calls)
    }

    @Test
    fun 초대를_만들_수_없으면_까닭을_보이고_버튼을_끈다() {
        val service = FakeContacts().apply { inviteBlocked = "invite_limit" }
        show(service)
        rule.tab("연락처")
        tap("연락처 추가")
        rule.onNodeWithText("초대 링크 만들기").performScrollTo().performClick()
        rule.onNodeWithText("초대 링크를 더 만들 수 없어요").assertExists()
        rule.onNodeWithText("초대 링크 만들기").assertIsNotEnabled()
    }

    @Test
    fun 지운_말하지_않는_것을_되돌린다() {
        val service = FakeContacts().apply { never = listOf(NeverItem("n1", "주소")) }
        show(service)
        rule.tab("나의 피클")
        rule.onNodeWithText("말하지 않는 것").performScrollTo().performClick()
        tap("삭제")
        tap("되돌리기")
        rule.onNodeWithText("지움").assertDoesNotExist()
        rule.onNodeWithText("주소").assertExists()
        assertEquals(listOf("deleteNever n1", "never 주소"), service.calls)
    }

    @Test
    fun 단계마다_무엇까지_말하는지_보이고_알림은_저장한_끄기의_반대다() {
        val service = FakeContacts(listOf(Contact("c1", "민지", "stranger", muted = true)))
        openDetail(service)
        for (line in listOf("공개 프로필만", "취향까지, 일정은 제안한 시간이 되는지만", "근황·취향·비는 시간까지, 위치와 일정 내용은 빼고", "지금 어디서 무엇을 하는지까지, 건강·돈 같은 것도")) {
            rule.onNodeWithText(line).assertExists()
        }
        rule.onNodeWithText("알림").performScrollTo().assertIsOff().performClick()
        assertEquals(listOf("update c1 false"), service.calls)
    }

    @Test
    fun 피클이_아는_것은_확인을_거쳐_삭제한다() {
        val service = FakeContacts().apply { facts = listOf(Fact("f1", "매운 것을 못 먹어요", "health", "all")) }
        show(service)
        rule.tab("나의 피클")
        rule.onNodeWithText("피클이 아는 것").performScrollTo().performClick()
        tap("삭제")
        rule.onNodeWithText("이 아는 것을 삭제할까요?").assertExists()
        assertEquals(emptyList<String>(), service.calls)
        rule.onAllNodesWithText("삭제")[1].performClick()
        rule.waitForIdle()
        assertEquals(listOf("deleteFact f1"), service.calls)
    }
}

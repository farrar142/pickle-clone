package app.pickleclone

import app.pickleclone.ui.peer.PeerErrandScreen
import androidx.compose.runtime.CompositionLocalProvider
import app.pickleclone.protocol.Contact
import app.pickleclone.ui.peer.ContactsUi
import app.pickleclone.ui.peer.LocalContacts
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.assertCountEquals
import app.pickleclone.ui.peer.parseStartsAt
import app.pickleclone.ui.peer.changed
import android.app.NotificationManager
import android.content.Context
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.CardSnapshot
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.PeerErrand
import app.pickleclone.protocol.PeerInboxItem
import app.pickleclone.protocol.PeerMessage
import app.pickleclone.protocol.PeerProposal
import app.pickleclone.protocol.PeerQuestion
import app.pickleclone.protocol.PeerRow
import app.pickleclone.protocol.PeerTalk
import app.pickleclone.push.PushNotifier
import app.pickleclone.ui.CardsUi
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.peer.LocalPeerTalkScreens
import app.pickleclone.ui.peer.PeerTalkHost
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File

/** 가짜 서버: 부른 것을 적고 정한 값을 준다. */
internal class FakePeerTalk : PeerTalk {
    override val changes = MutableSharedFlow<String?>(extraBufferCapacity = 4)
    val calls = mutableListOf<String>()
    var errand = PeerErrand("e1", state = "active", contactName = "민수")
    var inbox = emptyList<PeerInboxItem>()
    var answer: ApiResult<Unit> = ApiResult.Ok(Unit)

    private fun record(call: String) = answer.also { calls += call }

    var errandFails = false

    override suspend fun errand(id: String): ApiResult<PeerErrand> = if (errandFails) ApiResult.Failure(500, null) else ApiResult.Ok(errand)

    /** 답하는 동안 서버에서 바뀌는 모습. */
    var changeOnAnswer: PeerErrand? = null

    override suspend fun cancelErrand(id: String) = record("cancel $id")

    override suspend fun answerProposal(id: String, version: Int, approve: Boolean, text: String?) =
        record("proposal $id v$version $approve $text").also { changeOnAnswer?.let { errand = it } }

    override suspend fun cancelProposal(id: String) = record("cancelProposal $id")

    override suspend fun answerQuestion(id: String, text: String?) = record("question $id $text")

    override suspend fun inbox() = ApiResult.Ok(inbox)

    override suspend fun addFromInbox(errandId: String) = record("add $errandId")

    override suspend fun blockFromInbox(errandId: String) = record("block $errandId")
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PeerTalkScreenTest {
    @get:Rule
    val rule = createComposeRule()

    private val talk = FakePeerTalk()

    private fun fixture(name: String) = File(System.getProperty("pickle.fixtures")!!, "bundles/$name").readText()

    /** fixtures 의 그 상태를 채팅에 띄운다. */
    private fun showCard(bundle: String, case: Int, contacts: ContactsUi? = null) {
        val state = Json.parseToJsonElement(fixture("$bundle.cases.json")).jsonObject["cases"]!!.jsonArray[case].jsonObject["state"]!!
        val ref = "$bundle@1"
        val item = ChatItem("m:m1", "m1", null, "pickle", "card", Json.parseToJsonElement("""{"cardId":"c1","bundleRef":"$ref"}""").jsonObject, 1)
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalContacts provides contacts) {
                PeerTalkHost(talk) { peer ->
                    ChatHomeScreen(
                        pickleName = "피클",
                        state = ChatState(items = listOf(item), loaded = true, cards = mapOf("c1" to CardSnapshot(state, 1))),
                        onSend = {},
                        onChoose = { _, _ -> },
                        onSignOut = {},
                        cards = CardsUi(mapOf(ref to parseBundle(fixture("$bundle.bundle.json"))!!), holdMillis = 0, peer = peer),
                    )
                }
                }
            }
        }
    }

    private fun caseIndex(bundle: String, approveLabel: String? = null, status: String? = null): Int =
        Json.parseToJsonElement(fixture("$bundle.cases.json")).jsonObject["cases"]!!.jsonArray.indexOfFirst {
            val s = it.jsonObject["state"]!!.jsonObject
            (approveLabel == null || s["approveLabel"]?.jsonPrimitive?.content == approveLabel) &&
                (status == null || s["status"]?.jsonPrimitive?.content == status) &&
                // 질문만 있는 카드는 proposalId 가 null 이다.
                s["proposalId"]?.jsonPrimitive?.content != "null"
        }

    private fun caseState(bundle: String, case: Int) =
        Json.parseToJsonElement(fixture("$bundle.cases.json")).jsonObject["cases"]!!.jsonArray[case].jsonObject["state"]!!.jsonObject

    private fun click(text: String) {
        rule.onNodeWithText(text).performClick()
        rule.waitForIdle()
    }

    @Test
    fun peer_card_의_모든_상태가_제목과_상태_글을_보인다() {
        val cases = Json.parseToJsonElement(fixture("peer-card.cases.json")).jsonObject["cases"]!!.jsonArray
        val bundle = parseBundle(fixture("peer-card.bundle.json"))!!
        val index = androidx.compose.runtime.mutableIntStateOf(0)
        val item = ChatItem("m:m1", "m1", null, "pickle", "card", Json.parseToJsonElement("""{"cardId":"c1","bundleRef":"peer-card@1"}""").jsonObject, 1)
        rule.setContent {
            PickleTheme {
                val state = cases[index.intValue].jsonObject["state"]!!
                ChatHomeScreen("피클", ChatState(items = listOf(item), loaded = true, cards = mapOf("c1" to CardSnapshot(state, index.intValue.toLong()))), {}, { _, _ -> }, {}, cards = CardsUi(mapOf("peer-card@1" to bundle), holdMillis = 0))
            }
        }
        for (i in cases.indices) {
            index.intValue = i
            val state = cases[i].jsonObject["state"]!!.jsonObject
            rule.onNodeWithText(state["title"]!!.jsonPrimitive.content).assertExists()
            rule.onNodeWithText(state["statusText"]!!.jsonPrimitive.content).assertExists()
        }
    }

    @Test
    fun 확정_단추는_그_판의_승인을_보낸다() {
        val case = caseIndex("peer-card", approveLabel = "확정", status = "open")
        val state = caseState("peer-card", case)
        showCard("peer-card", case)
        click("확정")
        assertEquals(listOf("proposal ${state["proposalId"]!!.jsonPrimitive.content} v${state["version"]!!.jsonPrimitive.content} true null"), talk.calls)
    }

    @Test
    fun 약속을_안_할_때는_다른_말을_덧붙일_수_있다() {
        val case = caseIndex("peer-card", approveLabel = "확정", status = "open")
        val state = caseState("peer-card", case)
        showCard("peer-card", case)
        click("이 시간은 안 돼요")
        assertTrue(talk.calls.isEmpty())
        rule.onNodeWithContentDescription("다른 말 전하기 (선택)").performTextInput("일요일은 어때")
        rule.onNodeWithText("이 시간은 안 된다고 할까요?").assertExists()
        click("거절 보내기")
        rule.waitForIdle()
        assertEquals(listOf("proposal ${state["proposalId"]!!.jsonPrimitive.content} v${state["version"]!!.jsonPrimitive.content} false 일요일은 어때"), talk.calls)
    }

    @Test
    fun 옛_판_승인은_바뀌었다고_알린다() {
        talk.answer = ApiResult.Failure(409, null)
        showCard("peer-card", caseIndex("peer-card", approveLabel = "확정", status = "open"))
        click("확정")
        rule.onNodeWithText("내용이 바뀌었어요. 다시 확인해 주세요.").assertExists()
    }

    @Test
    fun 거절한_부탁은_약속의_말을_쓰지_않고_서버의_결과_말을_카드에_한_번_보인다() {
        talk.errand = PeerErrand(
            "e1",
            state = "closed",
            closedReason = "declined",
            outcomeText = "하지 않기로 했어요",
            outcomeKind = "no",
            contactName = "민수",
            messages = listOf(PeerMessage(false, "예약해 줄래?")),
            proposals = listOf(PeerProposal("p1", 1, "action", listOf(PeerRow("할 일", "예약")), "reject", "rejected")),
        )
        showCard("peer-result", 0)
        click("자세히")
        rule.onAllNodesWithText("하지 않기로 했어요").assertCountEquals(1)
        rule.onNodeWithText("약속이 잡히지 않았어요").assertDoesNotExist()
    }

    @Test
    fun peer_result_의_자세히는_용건_화면을_연다() {
        talk.errand = PeerErrand(
            "e1",
            state = "closed",
            closedReason = "agreed",
            contactName = "민수",
            messages = listOf(PeerMessage(true, "토요일 저녁 돼?"), PeerMessage(false, "좋아")),
            proposals = listOf(PeerProposal("p1", 1, "appointment", listOf(PeerRow("장소", "강남역")), "approve", "agreed", cancellable = true)),
        )
        showCard("peer-result", 0)
        click("자세히")
        rule.onNodeWithText("토요일 저녁 돼?").assertExists()
        rule.onAllNodesWithText("약속이 잡혔어요")[1].assertExists()
        rule.onNodeWithText("이야기 끝내기").assertDoesNotExist()
        rule.onNodeWithText("약속 취소").performScrollTo().performClick()
        rule.onNodeWithText("민수님 약속을 취소할까요?").assertExists()
        rule.onNodeWithText("상대에게 취소로 알려지며 되돌릴 수 없어요.").assertExists()
        rule.onAllNodesWithText("약속 취소")[1].performClick()
        rule.waitForIdle()
        assertEquals(listOf("cancelProposal p1"), talk.calls)
        rule.onNodeWithContentDescription("뒤로").performClick()
        rule.onNodeWithText("토요일 저녁 돼?").assertDoesNotExist()
    }

    @Test
    fun 용건_화면의_이름을_누르면_연락처면_프로필과_차단으로_간다() {
        talk.errand = PeerErrand("e1", state = "active", contactName = "민수", contactId = "c1")
        showCard("peer-result", 0, ContactsUi(FakeContacts(listOf(Contact("c1", "민수", "close"))), "https://pickle.example.test"))
        click("자세히")
        click("민수님 피클")
        rule.onNodeWithText("차단").performScrollTo().assertExists()
    }

    @Test
    fun 연락처에_없는_상대의_이름을_누르면_확인하고_차단한다() {
        talk.errand = PeerErrand("e1", state = "active", contactName = "민수")
        showCard("peer-result", 0)
        click("자세히")
        click("민수님 피클")
        assertTrue(talk.calls.isEmpty())
        click("차단")
        assertEquals(listOf("block e1"), talk.calls)
    }

    @Test
    fun 답할_질문이_있으면_질문_답_화면이_먼저다() {
        talk.errand = PeerErrand("e1", state = "waiting_owner", contactName = "민수", messages = listOf(PeerMessage(false, "뭐 좋아해?")), question = PeerQuestion("q1", "좋아하는 음식은?"))
        showCard("peer-result", 0)
        click("자세히")
        rule.onNodeWithText("좋아하는 음식은?").assertExists()
        rule.onNodeWithText("“뭐 좋아해?”").assertExists()
        rule.onNodeWithText("답은 민수님 쪽에 전해질 수 있어요", useUnmergedTree = true).assertExists()
        rule.onNodeWithText("답하기").assertIsNotEnabled()
        rule.onNodeWithContentDescription("답").performTextInput("국수")
        click("답하기")
        click("답하지 않기")
        rule.waitForIdle()
        assertEquals(listOf("question q1 국수", "question q1 null"), talk.calls)
    }

    @Test
    fun 채팅_카드의_부탁_거절은_누구에게_가는지_보이고_나서_보낸다() {
        val state = caseState("peer-card", 5)
        showCard("peer-card", 5)
        click("안 할래요")
        rule.onNodeWithText("이 부탁은 안 한다고 할까요?").assertExists()
        rule.onNodeWithText("민수님께 「하지 않기로 했어요」가 가고 이야기가 끝나요. 되돌릴 수 없어요.").assertExists()
        rule.onNodeWithContentDescription("다른 말 전하기 (선택)").assertDoesNotExist()
        click("돌아가기")
        assertTrue(talk.calls.isEmpty())
        click("안 할래요")
        click("거절 보내기")
        assertEquals(listOf("proposal ${state["proposalId"]!!.jsonPrimitive.content} v${state["version"]!!.jsonPrimitive.content} false null"), talk.calls)
    }

    @Test
    fun 용건_화면의_부탁_거절도_확인_창을_거친다() {
        talk.errand = waiting(PeerProposal("p1", 1, "action", listOf(PeerRow("할 일", "예약")), null, "open"))
        showCard("peer-result", 0)
        click("자세히")
        rule.onNodeWithText("안 할래요").performScrollTo().performClick()
        rule.onNodeWithText("민수님께 「하지 않기로 했어요」가 가고 이야기가 끝나요. 되돌릴 수 없어요.").assertExists()
        assertTrue(talk.calls.isEmpty())
        click("거절 보내기")
        assertEquals(listOf("proposal p1 v1 false null"), talk.calls)
    }

    @Test
    fun 받은_쪽_용건_화면의_약속_거절도_확인_창을_거친다() {
        talk.errand = waiting(appointment(1, "19:00"))
        showCard("peer-result", 0)
        click("자세히")
        rule.onNodeWithText("이 시간은 안 돼요").performScrollTo().performClick()
        rule.onNodeWithText("이 시간은 안 된다고 할까요?").assertExists()
        assertTrue(talk.calls.isEmpty())
        click("거절 보내기")
        assertEquals(listOf("proposal p1 v1 false null"), talk.calls)
    }

    // 채팅은 보이는 것만 그리므로 네 장이 다 들어가는 높이로 본다.
    @Test
    @org.robolectric.annotation.Config(qualifiers = "+w412dp-h1600dp")
    fun 같은_사람에게_부탁_둘이_거절되면_결과는_뒤의_카드만_말한다() {
        showTwoDeclined(talk)
        rule.onAllNodesWithText("하지 않기로 했어요").assertCountEquals(2)
        rule.onAllNodesWithText("내가 부탁한 말").assertCountEquals(4)
        rule.onAllNodesWithText("자세히").assertCountEquals(2)
        talk.errand = PeerErrand("e1", state = "closed", contactName = "민수", messages = listOf(PeerMessage(true, "용건 화면의 말")))
        rule.onAllNodes(hasClickAction() and hasText("김밥 예약해 줄 수 있어?"))[0].performClick()
        rule.onNodeWithText("용건 화면의 말").assertExists()
    }

    private fun showTwoDeclined(talk: FakePeerTalk) {
        val (items, cards) = twoDeclinedErrands()
        rule.setContent {
            PickleTheme {
                PeerTalkHost(talk) { peer ->
                    ChatHomeScreen(
                        pickleName = "피클",
                        state = ChatState(items = items, loaded = true, cards = cards),
                        onSend = {},
                        onChoose = { _, _ -> },
                        onSignOut = {},
                        cards = CardsUi(twoDeclinedBundles(), holdMillis = 0, peer = peer),
                    )
                }
            }
        }
    }

    private fun appointment(version: Int, time: String, status: String = "open") =
        PeerProposal("p$version", version, "appointment", listOf(PeerRow("시각", "2030년 12월 26일 (목) $time")), null, status)

    private fun waiting(vararg proposals: PeerProposal) =
        PeerErrand("e1", state = "waiting_owner", contactName = "민수", messages = listOf(PeerMessage(false, "그때 어때요?")), proposals = proposals.toList())

    @Test
    fun 답하는_사이_시각이_바뀌면_앞뒤를_말하고_바뀐_자리를_짚는다() {
        talk.errand = waiting(appointment(1, "19:00"))
        talk.answer = ApiResult.Failure(409, null)
        talk.changeOnAnswer = waiting(appointment(1, "19:00", "void"), appointment(2, "20:00"))
        showCard("peer-result", 0)
        click("자세히")
        click("확정")
        rule.onNodeWithText("보내지 못했어요").assertExists()
        rule.onNodeWithText("시각이 바뀌었어요: 19:00 → 20:00. 다시 확인해 주세요.").assertExists()
        click("닫기")
        rule.onNodeWithText("2030년 12월 26일 (목) 19:00 → 20:00").assertExists()
        rule.onNodeWithText("지난 제안").assertDoesNotExist()
        rule.onNodeWithText("이 시간은 안 돼요").assertExists()
    }

    @Test
    fun 이야기_끝내기는_확인을_거친다() {
        talk.errand = waiting(appointment(1, "19:00"))
        showCard("peer-result", 0)
        click("자세히")
        click("이야기 끝내기")
        rule.onNodeWithText("민수님과의 이야기를 끝낼까요?").assertExists()
        assertTrue(talk.calls.isEmpty())
        rule.onAllNodesWithText("이야기 끝내기")[1].performClick()
        rule.waitForIdle()
        assertEquals(listOf("cancel e1"), talk.calls)
    }

    @Test
    fun 올해_약속은_연도를_빼고_날짜가_바뀌면_통째로_견준다() {
        assertEquals("12월 26일 (목) 19:00", parseStartsAt("2030년 12월 26일 (목) 19:00")!!.full(2030))
        assertEquals("12월 26일 (목) 19:00" to "12월 27일 (금) 19:00", changed("2030년 12월 26일 (목) 19:00", "2030년 12월 27일 (금) 19:00", 2030).let { it.from to it.to })
    }

    @Test
    fun 답할_질문_카드의_머리띠_글은_한_번만_보인다() {
        showCard("peer-card", 1)
        assertEquals(1, rule.onAllNodesWithText("내 답이 필요해요").fetchSemanticsNodes().size)
    }

    @Test
    fun 약속_확인_카드는_확인_머리띠를_두른다() {
        showCard("peer-card", 2)
        assertEquals(1, rule.onAllNodesWithText("확인해 주세요").fetchSemanticsNodes().size)
        rule.onNodeWithText("이 시간은 안 돼요").assertExists()
    }

    private fun showInbox() {
        rule.setContent { PickleTheme { PeerTalkHost(talk) { LocalPeerTalkScreens.current.inbox!!.invoke {} } } }
    }

    @Test
    fun 추가_대화가_없으면_빈_상태이고_바뀌면_다시_받는다() {
        showInbox()
        rule.onNodeWithText("새로 온 대화가 없어요").assertExists()
        talk.inbox = listOf(PeerInboxItem("e9", "지수", "안녕"))
        talk.changes.tryEmit(null)
        rule.waitForIdle()
        rule.onNodeWithText("지수님 피클").assertExists()
    }

    @Test
    fun 추가_대화에서_추가하거나_확인하고_차단한다() {
        talk.inbox = listOf(PeerInboxItem("e9", "지수", "안녕"))
        showInbox()
        click("연락처에 추가")
        click("차단")
        rule.onNodeWithText("지수님 피클을 차단할까요?").assertExists()
        rule.onAllNodesWithText("차단")[1].performClick()
        rule.waitForIdle()
        assertEquals(listOf("add e9", "block e9"), talk.calls)
    }

    @Test
    fun 피클_대화_푸시는_전경이_아니면_알린다() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        shadowOf(context as android.app.Application).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        val data = mapOf("type" to "peer", "errandId" to "e1", "cardId" to "c1", "title" to "민수님 일로 확인이 필요해요")
        assertFalse(PushNotifier(context) { true }.handle(data))
        assertFalse(PushNotifier(context) { false }.handle(data - "cardId"))
        assertTrue(PushNotifier(context) { false }.handle(data))
        val manager = context.getSystemService(NotificationManager::class.java)
        val shown = manager.activeNotifications.single()
        assertEquals("민수님 일로 확인이 필요해요", shown.notification.extras.getString(android.app.Notification.EXTRA_TITLE))
        PushNotifier(context).cancelSeen(setOf("c1"))
        assertTrue(manager.activeNotifications.isEmpty())
    }

    @Test
    fun 대화를_열지_못하면_그_자리에서_대화하기로_다시_연다() {
        talk.errandFails = true
        rule.setContent { PickleTheme { PeerErrandScreen(talk, "e1") {} } }
        rule.onNodeWithText("대화를 열지 못했어요").assertExists()
        talk.errandFails = false
        rule.onNodeWithText("대화하기").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("대화를 열지 못했어요").assertDoesNotExist()
    }
}

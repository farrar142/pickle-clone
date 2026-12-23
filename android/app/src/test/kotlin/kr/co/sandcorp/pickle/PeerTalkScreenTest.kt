package kr.co.sandcorp.pickle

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
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.interpreter.parseBundle
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.CardSnapshot
import kr.co.sandcorp.pickle.protocol.ChatItem
import kr.co.sandcorp.pickle.protocol.ChatState
import kr.co.sandcorp.pickle.protocol.PeerErrand
import kr.co.sandcorp.pickle.protocol.PeerInboxItem
import kr.co.sandcorp.pickle.protocol.PeerMessage
import kr.co.sandcorp.pickle.protocol.PeerProposal
import kr.co.sandcorp.pickle.protocol.PeerQuestion
import kr.co.sandcorp.pickle.protocol.PeerRow
import kr.co.sandcorp.pickle.protocol.PeerTalk
import kr.co.sandcorp.pickle.push.PushNotifier
import kr.co.sandcorp.pickle.ui.CardsUi
import kr.co.sandcorp.pickle.ui.ChatHomeScreen
import kr.co.sandcorp.pickle.ui.peer.LocalPeerTalkScreens
import kr.co.sandcorp.pickle.ui.peer.PeerTalkHost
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
private class FakePeerTalk : PeerTalk {
    override val changes = MutableSharedFlow<String?>(extraBufferCapacity = 4)
    val calls = mutableListOf<String>()
    var errand = PeerErrand("e1", state = "active", contactName = "민수")
    var inbox = emptyList<PeerInboxItem>()
    var answer: ApiResult<Unit> = ApiResult.Ok(Unit)

    private fun record(call: String) = answer.also { calls += call }

    override suspend fun errand(id: String) = ApiResult.Ok(errand)

    override suspend fun cancelErrand(id: String) = record("cancel $id")

    override suspend fun answerProposal(id: String, version: Int, approve: Boolean, text: String?) = record("proposal $id v$version $approve $text")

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
    private fun showCard(bundle: String, case: Int) {
        val state = Json.parseToJsonElement(fixture("$bundle.cases.json")).jsonObject["cases"]!!.jsonArray[case].jsonObject["state"]!!
        val ref = "$bundle@1"
        val item = ChatItem("m:m1", "m1", null, "pickle", "card", Json.parseToJsonElement("""{"cardId":"c1","bundleRef":"$ref"}""").jsonObject, 1)
        rule.setContent {
            PickleTheme {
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
        click("안 할래요")
        assertTrue(talk.calls.isEmpty())
        rule.onNodeWithText("다른 말 전하기 (선택)").performTextInput("일요일은 어때")
        rule.onAllNodesWithText("안 할래요")[1].performClick()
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
        rule.onNodeWithText("확정했어요").assertExists()
        rule.onNodeWithText("그만두기").assertDoesNotExist()
        rule.onNodeWithText("약속 취소").performScrollTo().performClick()
        rule.onNodeWithText("상대에게도 취소로 알려요").assertExists()
        rule.onAllNodesWithText("약속 취소")[1].performClick()
        rule.waitForIdle()
        assertEquals(listOf("cancelProposal p1"), talk.calls)
        rule.onNodeWithContentDescription("뒤로").performClick()
        rule.onNodeWithText("토요일 저녁 돼?").assertDoesNotExist()
    }

    @Test
    fun 답할_질문이_있으면_질문_답_화면이_먼저다() {
        talk.errand = PeerErrand("e1", state = "waiting_owner", contactName = "민수", messages = listOf(PeerMessage(false, "뭐 좋아해?")), question = PeerQuestion("q1", "좋아하는 음식은?"))
        showCard("peer-result", 0)
        click("자세히")
        rule.onNodeWithText("좋아하는 음식은?").assertExists()
        rule.onNodeWithText("뭐 좋아해?").assertExists()
        rule.onNodeWithText("답은 민수님 쪽에 전해질 수 있어요", useUnmergedTree = true).assertExists()
        rule.onNodeWithText("답하기").assertIsNotEnabled()
        rule.onNodeWithText("답").performTextInput("국수")
        rule.onNodeWithText("답하기").performScrollTo().performClick()
        rule.onNodeWithText("답하지 않기").performScrollTo().performClick()
        rule.waitForIdle()
        assertEquals(listOf("question q1 국수", "question q1 null"), talk.calls)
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
        rule.onNodeWithText("지수").assertExists()
    }

    @Test
    fun 추가_대화에서_추가하거나_확인하고_차단한다() {
        talk.inbox = listOf(PeerInboxItem("e9", "지수", "안녕"))
        showInbox()
        click("연락처에 추가")
        click("차단")
        rule.onNodeWithText("지수님의 말을 더 받지 않아요. 기다리던 말은 지워져요").assertExists()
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
}

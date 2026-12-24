package kr.co.sandcorp.pickle

import kr.co.sandcorp.pickle.protocol.ChatItem
import kr.co.sandcorp.pickle.protocol.CardSnapshot
import org.junit.Assert.assertTrue
import androidx.compose.ui.test.onAllNodesWithText
import kr.co.sandcorp.pickle.ui.CardsUi
import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.protocol.ChatState
import kr.co.sandcorp.pickle.protocol.Contact
import kr.co.sandcorp.pickle.protocol.Fact
import kr.co.sandcorp.pickle.protocol.PeerErrand
import kr.co.sandcorp.pickle.protocol.PeerInboxItem
import kr.co.sandcorp.pickle.protocol.PeerMessage
import kr.co.sandcorp.pickle.protocol.PeerProposal
import kr.co.sandcorp.pickle.protocol.PeerQuestion
import kr.co.sandcorp.pickle.protocol.PeerRow
import kr.co.sandcorp.pickle.ui.ChatHomeScreen
import kr.co.sandcorp.pickle.ui.peer.ContactsUi
import kr.co.sandcorp.pickle.ui.peer.FactsPage
import kr.co.sandcorp.pickle.ui.peer.LocalContacts
import kr.co.sandcorp.pickle.ui.peer.PeerErrandScreen
import kr.co.sandcorp.pickle.ui.peer.PeerInboxScreen
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog
import java.io.File

/**
 * 연락처·부탁 화면을 그려 보고, `-Ppickle.screenshotDir` 를 주면 PNG 로 남긴다:
 * 입력 칸이 든 확인 창은 Robolectric 에서 한가해지지 않아 그리지 않는다.
 * ./gradlew :app:testProdDebugUnitTest --tests '*ContactsScreenshotTest' -Ppickle.screenshotDir=<폴더> (android/ 기준)
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xhdpi")
class ContactsScreenshotTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val dir = System.getProperty("pickle.screenshotDir").orEmpty()

    private fun write(bitmap: Bitmap, name: String) {
        if (dir.isEmpty()) return
        File(dir).mkdirs()
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun draw(view: View, name: String) {
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        write(bitmap, name)
    }

    private fun shoot(name: String) {
        rule.waitForIdle()
        draw(rule.activity.window.decorView, name)
    }

    /** 확인 창은 창이 따로라 그 창만 그린다. */
    private fun shootDialog(name: String) {
        rule.waitForIdle()
        draw(ShadowDialog.getLatestDialog().window!!.decorView, name)
    }

    private fun twoDeclined(name: String, errands: Pair<List<ChatItem>, Map<String, CardSnapshot>> = twoDeclinedErrands()) {
        val (items, cards) = errands
        rule.setContent {
            PickleTheme {
                ChatHomeScreen(
                    pickleName = "콩이",
                    state = ChatState(items = items, loaded = true, cards = cards),
                    onSend = {},
                    onChoose = { _, _ -> },
                    onSignOut = {},
                    cards = CardsUi(twoDeclinedBundles(), holdMillis = 0),
                )
            }
        }
        shoot(name)
    }

    @Test
    fun 같은_사람에게_부탁_둘_둘_다_거절() = twoDeclined("peer-declined-twice")

    @Test
    @Config(qualifiers = "+night")
    fun 부탁_둘_거절_어두운_화면() = twoDeclined("peer-declined-twice-dark")

    @Test
    @Config(qualifiers = "w320dp-h1400dp-xhdpi", fontScale = 2f)
    fun 부탁_둘_거절_큰_글씨_좁은_화면() = twoDeclined("peer-declined-twice-large")

    @Test
    @Config(qualifiers = "w320dp-h1800dp-night-xhdpi", fontScale = 2f)
    fun 끝난_카드_큰_글씨_좁은_어두운_화면() {
        twoDeclined("peer-ended-large-dark", longEndedErrands())
        // 부탁한 말과 받은 말은 한 줄에서 끊기지 않고 줄을 바꾼다(글 노드의 높이가 한 줄짜리 머리말보다 크다).
        fun heights(text: String) = rule.onAllNodesWithText(text, useUnmergedTree = true).fetchSemanticsNodes().map { it.size.height }
        val oneLine = heights("내가 부탁한 말").first()
        for (said in listOf(LONG_ASK, LONG_THEIR_ASK)) {
            val lines = heights(said)
            assertTrue("$said $lines $oneLine", lines.isNotEmpty() && lines.all { it > oneLine * 2 })
        }
    }

    private fun tap(text: String) = rule.onNodeWithText(text).performClick()

    private val service = FakeContacts(listOf(Contact("c1", "나리", "close", note = "약속은 저녁 7시 이후로"), Contact("c2", "민수", "acquaintance"))).apply {
        appointment = true
        facts = listOf(Fact("f1", "매운 음식을 잘 못 먹어요", "health", "all"), Fact("f2", "주말에 등산을 해요", "hobby", "acquaintance"))
    }

    private val ui = ContactsUi(service, "https://pickle.example.test")

    private val talk = FakePeerTalk()

    private fun proposal(version: Int, time: String, status: String) = PeerProposal(
        "p$version", version, "appointment",
        listOf(PeerRow("시각", "2030년 12월 26일 (목) $time"), PeerRow("장소", "강남역 11번 출구")), null, status,
    )

    private val errand = PeerErrand(
        "e1", state = "waiting_owner", contactName = "나리",
        messages = listOf(PeerMessage(true, "토요일 저녁 되는 시간 있어?"), PeerMessage(false, "토요일 저녁 8시 어때요?")),
        proposals = listOf(proposal(1, "19:00", "void"), proposal(2, "20:00", "open")),
    )

    @Test
    fun 연락처_탭() {
        rule.setContent {
            PickleTheme { CompositionLocalProvider(LocalContacts provides ui) { ChatHomeScreen("콩이", ChatState(), {}, { _, _ -> }, {}) } }
        }
        tap("연락처")
        shoot("01-list")
        tap("연락처 추가")
        shoot("04-add")
        tap("새 ID 받기")
        shootDialog("05-rotate")
        tap("취소")
        rule.onNodeWithText("초대 링크 만들기").performScrollTo().performClick()
        shoot("08-invite-links")
        rule.onNodeWithContentDescription("뒤로").performClick()
        rule.onNodeWithContentDescription("뒤로").performClick()
        tap("나리")
        shoot("10-detail")
        rule.onNodeWithText("삭제").performScrollTo()
        shoot("10-detail-end")
        tap("삭제")
        shootDialog("11-delete")
    }

    @Test
    fun 빈_연락처() {
        val empty = ContactsUi(FakeContacts(), "https://pickle.example.test")
        rule.setContent {
            PickleTheme { CompositionLocalProvider(LocalContacts provides empty) { ChatHomeScreen("콩이", ChatState(), {}, { _, _ -> }, {}) } }
        }
        tap("연락처")
        shoot("02-empty")
    }

    @Test
    fun 추가_확인() {
        val pending = kotlinx.coroutines.flow.MutableStateFlow<String?>("ABCD234567")
        val linked = ContactsUi(service, "https://pickle.example.test", pendingContact = pending, onContactLinkShown = { pending.value = null })
        rule.setContent {
            PickleTheme { CompositionLocalProvider(LocalContacts provides linked) { ChatHomeScreen("콩이", ChatState(), {}, { _, _ -> }, {}) } }
        }
        shoot("07-confirm")
    }

    @Test
    fun 새_요청과_용건과_아는_것() {
        var page by mutableStateOf(0)
        talk.inbox = listOf(PeerInboxItem("e9", "박서준", "안녕하세요, 동아리에서 뵌 박서준이에요."))
        talk.errand = errand
        rule.setContent {
            PickleTheme {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    when (page) {
                        0 -> PeerInboxScreen(talk) {}
                        1 -> PeerErrandScreen(talk, "e1") {}
                        2 -> PeerErrandScreen(talk, "e2") {}
                        3 -> PeerErrandScreen(talk, "e3") {}
                        else -> FactsPage(ui)
                    }
                }
            }
        }
        shoot("14-inbox")
        page = 1
        shoot("26-changed")
        tap("이야기 끝내기")
        shootDialog("24-stop")
        tap("취소")
        talk.errand = errand.copy(
            state = "closed", closedReason = "agreed", messages = listOf(PeerMessage(true, "7시에 강남역에서 만나요.")),
            proposals = listOf(proposal(1, "19:00", "agreed").copy(myAnswer = "approve", cancellable = true)),
        )
        page = 2
        shoot("17-done")
        talk.errand = errand.copy(question = PeerQuestion("q1", "매운 음식도 괜찮은지 알려 줄까요?"), proposals = emptyList())
        page = 3
        shoot("21-question")
        page = 4
        shoot("facts")
    }
}

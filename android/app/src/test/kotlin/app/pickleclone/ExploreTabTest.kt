package app.pickleclone

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.proactive.ExploreTab
import app.pickleclone.ui.LocalSwipeDelete
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.swipeLeft
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveUi
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.tab_explore
import kotlinx.coroutines.flow.MutableSharedFlow
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ExploreTabTest {
    @get:Rule
    val rule = createComposeRule()

    private val server = FakeServer()
    private var chatOpened = 0

    @After
    fun stop() = server.shutdown()

    private val two = """{"cards":[
        {"id":"c1","group":"starter","title":"장보기","body":"살 것을 골라요","message":"이번 주 장 볼 것을 골라 줘"},
        {"id":"c2","group":"suggestion","title":"화분","body":"물 줄 날","message":"화분 물 주는 날을 알려 줘"}
    ],"pending":false,"refreshesLeft":3}"""

    private val tabbed = """{"cards":[
        {"id":"c2","group":"suggestion","title":"화분","body":"물 줄 날","message":"화분 물 주는 날을 알려 줘","category":"schedule"}
    ],"categoryCards":[
        {"id":"k1","group":"category","title":"택배 조회","body":"어디쯤","message":"택배를 조회해 줘","category":"shopping"},
        {"id":"k2","group":"category","title":"날짜 넣기","body":"캘린더","message":"날짜를 넣어 줘","category":"schedule"}
    ],"pending":false,"refreshesLeft":3}"""

    private fun show(swipeDelete: Boolean = false) {
        val api = PickleApi(server.baseUrl)
        val store = InMemorySessionStore().apply { save(StoredSession("a1", "r1", "u1")) }
        val proactive = ProactiveServer(api, SessionManager(api, store), MutableSharedFlow())
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive), LocalSwipeDelete provides swipeDelete) {
                    ExploreTab(Res.string.tab_explore, "삐뺘") { chatOpened++ }
                }
            }
        }
    }

    private fun await(text: String) = rule.waitUntil(5_000) { rule.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }

    private fun awaitRequest(path: String) = rule.waitUntil(5_000) { server.count(path) > 0 }

    @Test
    fun 두_묶음에서_자세히를_보고_시작하면_채팅으로_간다() {
        server.on("GET", "/v1/explore", two)
        server.on("POST", "/v1/explore/c2/start", """{"messageId":"m1"}""")
        show()
        await("이런 일을 맡겨 보세요")
        rule.onNodeWithText("삐뺘의 제안").assertExists()
        rule.onNodeWithText("화분").performClick()
        rule.onNodeWithText("화분 물 주는 날을 알려 줘").assertExists()
        rule.onNodeWithText("시작하기").performClick()
        rule.waitUntil(5_000) { chatOpened == 1 }
    }

    @Test
    fun 분류_탭은_그_분류의_카드와_제안을_보이고_시작을_바로_누른다() {
        server.on("GET", "/v1/explore", tabbed)
        server.on("POST", "/v1/explore/k1/start", """{"messageId":"m1"}""")
        show()
        await("화분")
        rule.onNodeWithText("택배 조회").assertDoesNotExist()
        rule.onNodeWithText("일정·알림").performClick()
        rule.onNodeWithText("날짜 넣기").assertExists()
        rule.onNodeWithText("화분").assertExists()
        rule.onNodeWithText("여행").performClick()
        rule.onNodeWithText("아직 카드가 없어요").assertExists()
        rule.onNodeWithText("쇼핑").performClick()
        rule.onNodeWithText("시작").performClick()
        rule.waitUntil(5_000) { chatOpened == 1 }
    }

    @Test
    fun 제안에_좋아요를_누르고_다시_눌러_푼다() {
        server.on("GET", "/v1/explore", tabbed)
        server.on("POST", "/v1/explore/c2/like", "", 204)
        server.on("DELETE", "/v1/explore/c2/like", "", 204)
        show()
        await("화분")
        rule.onNodeWithText("좋아요").performClick()
        rule.onNodeWithText("좋아요").assertIsSelected()
        awaitRequest("/v1/explore/c2/like")
        rule.onNodeWithText("좋아요").performClick()
        rule.onNodeWithText("좋아요").assertIsNotSelected()
        rule.waitUntil(5_000) { server.requests.any { it.method == "DELETE" && it.path == "/v1/explore/c2/like" } }
    }

    @Test
    fun 상세의_휴지통으로_지우고_되돌린다() {
        server.on("GET", "/v1/explore", two)
        server.on("DELETE", "/v1/explore/c1", "", 204)
        server.on("POST", "/v1/explore/c1/restore", "", 204)
        show()
        await("장보기")
        rule.onNodeWithText("장보기").performClick()
        rule.onNodeWithContentDescription("삭제").performClick()
        rule.onNodeWithText("장보기").assertDoesNotExist()
        rule.onNodeWithText("되돌리기").performClick()
        rule.onNodeWithText("장보기").assertExists()
    }

    @Test
    fun 아이폰은_왼쪽으로_밀어_지우고_되돌리면_제자리에_있다() {
        server.on("GET", "/v1/explore", two)
        server.on("DELETE", "/v1/explore/c1", "", 204)
        server.on("POST", "/v1/explore/c1/restore", "", 204)
        show(swipeDelete = true)
        await("장보기")
        rule.onNodeWithText("장보기").performTouchInput { swipeLeft(startX = right, endX = left - 2_000f) }
        awaitRequest("/v1/explore/c1")
        rule.onNodeWithText("되돌리기").performClick()
        awaitRequest("/v1/explore/c1/restore")
        rule.onNodeWithText("장보기").assertIsDisplayed()
        assertEquals(1, server.requests.count { it.method == "DELETE" })
    }

    @Test
    fun 지운_카드를_되돌린다() {
        server.on("GET", "/v1/explore", two)
        server.on("DELETE", "/v1/explore/c1", "", 204)
        server.on("POST", "/v1/explore/c1/restore", "", 204)
        show()
        await("장보기")
        rule.onAllNodesWithContentDescription("삭제")[0].performClick()
        rule.onNodeWithText("장보기").assertDoesNotExist()
        rule.onNodeWithText("되돌리기").performClick()
        rule.onNodeWithText("장보기").assertExists()
        awaitRequest("/v1/explore/c1/restore")
    }

    @Test
    fun 되돌리기는_5초_뒤에_사라진다() {
        server.on("GET", "/v1/explore", two)
        server.on("DELETE", "/v1/explore/c1", "", 204)
        show()
        await("장보기")
        rule.mainClock.autoAdvance = false
        rule.onAllNodesWithContentDescription("삭제")[0].performClick()
        rule.mainClock.advanceTimeBy(4_000)
        rule.onNodeWithText("되돌리기").assertExists()
        rule.mainClock.advanceTimeBy(1_500)
        rule.onNodeWithText("되돌리기").assertDoesNotExist()
    }

    @Test
    fun 빈_목록을_당기면_새로_받는다() {
        server.on("GET", "/v1/explore", """{"cards":[],"pending":false,"refreshesLeft":3}""")
        server.on("POST", "/v1/explore/refresh", two)
        show()
        await("당겨서 새로 고침")
        rule.onRoot().performTouchInput { swipeDown(startY = top + height / 3f, endY = bottom) }
        await("장보기")
        assertEquals(1, server.count("/v1/explore/refresh"))
    }

    @Test
    fun 불러오지_못하면_다시_시도한다() {
        server.on("GET", "/v1/explore", "{}", 500)
        show()
        await("불러오지 못했어요")
        server.on("GET", "/v1/explore", two)
        rule.onNodeWithText("다시 시도").performClick()
        await("장보기")
    }

    @Test
    fun 둘러보기가_꺼진_서버에서는_준비_중이다() {
        server.on("GET", "/v1/explore", """{"cards":[],"pending":false,"refreshesLeft":0}""")
        show()
        await("준비 중이에요")
    }
}

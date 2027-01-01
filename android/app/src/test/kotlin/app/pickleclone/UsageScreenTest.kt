package app.pickleclone

import app.pickleclone.protocol.ticketShop
import app.pickleclone.protocol.ApiResult
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.hasSetTextAction
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.LocalUsage
import app.pickleclone.ui.StoreBought
import app.pickleclone.ui.StoreCheckout
import app.pickleclone.ui.UsageUi
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.SocketPolicy
import app.pickleclone.ui.rememberUsage
import kotlinx.coroutines.flow.MutableSharedFlow
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 명세 21 §3: 한도에 닿으면 입력을 막고, 「나의 피클」의 사용량 카드에서 티켓을 쓴다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class UsageScreenTest {
    @get:Rule
    val rule = createComposeRule()

    private val fake = FakeServer()

    @After
    fun down() = fake.shutdown()

    private fun usage(exhausted: Boolean, tickets: Int) =
        """{"enabled":true,"percent":${if (exhausted) 100 else 0},"resetAt":"2099-01-01T00:00:00.000Z","exhausted":$exhausted,"tickets":$tickets,"auto":false}"""

    private fun show() {
        // 첫 구성이 끝난 뒤에 답한다. 시험에서는 효과가 응답 스레드에서 값을 쓰므로, 구성 도중에 쓴 값은 다시 그려지지 않는다.
        val composed = java.util.concurrent.CountDownLatch(1)
        fake.handler = { r -> if (r.path == "/v1/usage") composed.await(5, java.util.concurrent.TimeUnit.SECONDS); null }
        val api = PickleApi(fake.baseUrl)
        val sessions = SessionManager(api, InMemorySessionStore().apply { save(StoredSession("a", "r", "u1")) })
        val server = ProactiveServer(api, sessions, MutableSharedFlow<ServerEvent.Proactive>())
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalUsage provides rememberUsage(server)) {
                    ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {})
                }
            }
        }
        rule.waitForIdle()
        composed.countDown()
    }

    private fun waitForText(text: String) =
        rule.waitUntil(5_000) { runCatching { rule.onNodeWithText(text, substring = true).assertExists() }.isSuccess }

    @Test
    fun 한도에_닿으면_입력이_막히고_카드에서_티켓을_쓴다() {
        fake.on("GET", "/v1/usage", usage(exhausted = true, tickets = 1))
        fake.on("POST", "/v1/usage/tickets/use", usage(exhausted = false, tickets = 0).dropLast(1) + ""","result":"used"}""")
        show()
        waitForText("오늘 한도를 다 썼어요")
        rule.onNodeWithContentDescription("보내기").assertIsNotEnabled()

        rule.tab("나의 피클")
        rule.onNodeWithText("일일 사용량 한도").assertExists()
        rule.onNodeWithText("티켓 1장").assertExists()
        fake.on("GET", "/v1/usage", usage(exhausted = false, tickets = 0))
        rule.onNodeWithText("티켓 사용").performClick()
        waitForText("티켓 0장")
        rule.onNodeWithText("오늘 한도를 다 썼어요", substring = true).assertDoesNotExist()
        rule.onNodeWithText("티켓 사용").assertIsNotEnabled()
    }

    @Test
    fun 답을_못_받은_구매는_화면을_다시_열어_눌러도_같은_키로_보낸다() = kotlinx.coroutines.runBlocking {
        val api = PickleApi(fake.baseUrl)
        val sessions = SessionManager(api, InMemorySessionStore().apply { save(StoredSession("a", "r", "u1")) })
        val server = ProactiveServer(api, sessions, MutableSharedFlow<ServerEvent.Proactive>())
        fake.handler = { if (it.path == "/v1/usage/purchases") MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST) else null }
        UsageUi(server).buy("full") {}
        fake.handler = { null }
        fake.on("POST", "/v1/usage/purchases", """{"id":"p","status":"paid","url":null}""")
        UsageUi(server).buy("full") {}
        val sent = fake.requests.filter { it.path == "/v1/usage/purchases" }.map { it.body.clone().readUtf8() }
        org.junit.Assert.assertEquals(1, sent.distinct().size)
    }

    @Test
    fun 스토어가_있는_앱도_값_목록을_받는다() = kotlinx.coroutines.runBlocking {
        fake.on("GET", "/v1/usage/shop?platform=ios", """{"currency":"KRW","items":[{"kind":"full","price":4600}]}""")
        val got = PickleApi(fake.baseUrl).ticketShop("a", "ios")
        org.junit.Assert.assertEquals(listOf("full"), (got as ApiResult.Ok).value.items.map { it.kind })
    }

    @Test
    fun 결제_라이브러리가_답을_두_번_줘도_구매_복원은_한_번만_이어간다() = kotlinx.coroutines.runBlocking {
        val api = PickleApi(fake.baseUrl)
        val sessions = SessionManager(api, InMemorySessionStore().apply { save(StoredSession("a", "r", "u1")) })
        val twice = object : StoreCheckout {
            override val platform = "android"
            override fun buy(productId: String, orderId: String, done: (StoreBought?) -> Unit) = Unit
            override fun unfinished(done: (List<StoreBought>) -> Unit) = repeat(2) { done(emptyList()) }
            override fun finish(receipt: String) = Unit
        }
        UsageUi(ProactiveServer(api, sessions, MutableSharedFlow<ServerEvent.Proactive>()), twice).restorePurchases()
    }

    @Test
    fun 주간_한도를_알리고_절반_티켓과_후기_링크와_구매를_쓴다() {
        val state = """{"enabled":true,"percent":80,"resetAt":"2099-01-01T00:00:00.000Z","exhausted":true,"tickets":0,"halfTickets":1,"auto":true,"period":"week"}"""
        fake.on("GET", "/v1/usage", state)
        fake.on("GET", "/v1/usage/shop", """{"currency":"KRW","items":[{"kind":"half","price":2300},{"kind":"full","price":4600}]}""")
        fake.on("POST", "/v1/usage/tickets/use", state.dropLast(1) + ""","result":"used"}""")
        fake.on("POST", "/v1/usage/reviews", state.dropLast(1) + ""","review":"pending"}""")
        fake.on("POST", "/v1/usage/purchases", """{"id":"p","status":"paid","url":null}""")
        show()
        waitForText("이번 주 한도를 다 썼어요")
        rule.onNodeWithContentDescription("보내기").assertIsNotEnabled()

        rule.tab("나의 피클")
        rule.onNodeWithText("절반 티켓 1장").assertExists()
        rule.onNodeWithText("절반 티켓 사용").performScrollTo().performClick()
        rule.waitUntil(5_000) { fake.requests.any { it.path == "/v1/usage/tickets/use" && "half" in it.body.clone().readUtf8() } }

        rule.onNodeWithText("초기화 티켓 획득하기").performScrollTo().performClick()
        waitForText("절반 티켓 2,300원")
        rule.onNode(hasSetTextAction() and hasText("https://")).performScrollTo().performTextInput("https://example.com/post")
        // 구매 뒤의 다시 읽기가 검토 상태를 지우지 않게 서버의 답도 바꾼다.
        fake.on("GET", "/v1/usage", state.dropLast(1) + ""","review":"pending"}""")
        rule.onNodeWithText("후기 링크 내기").performScrollTo().performClick()
        waitForText("검토 중")
        rule.onNodeWithText("전체 티켓 4,600원").performScrollTo().performClick()
        rule.waitUntil(5_000) { fake.requests.any { it.path == "/v1/usage/purchases" } }
    }
}


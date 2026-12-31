package app.pickleclone

import androidx.compose.ui.test.hasContentDescription
import androidx.lifecycle.Lifecycle
import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveUi
import kotlinx.coroutines.flow.MutableSharedFlow
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import app.pickleclone.ui.CardsUi
import app.pickleclone.ui.live.TakeoverCardActions
import org.junit.Assert.assertEquals

/** 「한 일」과 진행 내역·취소(가짜 서버, 명세 16 §5). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class TaskHistoryTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val server = FakeServer()
    private val harness = Harness(server).also { it.store.save(StoredSession("access", "refresh", "u1")) }
    private val proactive = ProactiveServer(harness.api, harness.sessions, MutableSharedFlow<ServerEvent.Proactive>())

    @org.junit.After
    fun down() = server.shutdown()

    private fun await(text: String) = rule.waitUntil(5_000) {
        rule.waitForIdle()
        rule.onAllNodes(hasText(text, substring = true)).fetchSemanticsNodes().isNotEmpty()
    }

    @Test
    fun 한_일에서_작업의_내역을_열고_취소한다() {
        server.on("GET", "/v1/history", """{"items":[{"kind":"task","id":"t1","title":"맛집 찾기","status":"running","at":"2026-01-01T03:00:00.000Z"}],"next":null}""")
        server.on("GET", "/v1/tasks/t1", """{"id":"t1","title":"맛집 찾기","status":"running","createdAt":"2026-01-01T03:00:00.000Z","steps":[{"label":"검색했어요","at":null}],"keepsCall":true}""")
        server.on("POST", "/v1/tasks/t1/cancel", "", 204)
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive)) {
                    ChatHomeScreen("피클", ChatState(), {}, { _, _ -> }, {})
                }
            }
        }
        rule.onNodeWithText("나의 피클").performClick()
        await("한 일")
        rule.onNodeWithText("한 일").performClick()
        await("맛집 찾기")
        rule.onNodeWithText("맛집 찾기").performClick()
        await("검색했어요")
        rule.onNodeWithContentDescription("더 보기").performClick()
        rule.onNodeWithText("작업 취소").performClick()
        rule.onNodeWithText("진행 중인 전화는 끊기지 않아요", substring = true).assertExists()
        rule.onNodeWithText("취소").performClick()
        rule.waitUntil(5_000) {
            rule.waitForIdle()
            server.requests.any { it.method == "POST" && it.path == "/v1/tasks/t1/cancel" }
        }
    }

    @Test
    fun 취소를_묻는_사이에_끝나면_취소하지_못했다고_알린다() {
        server.on("GET", "/v1/history", """{"items":[{"kind":"task","id":"t1","title":"긴 문서","status":"queued","at":"2026-01-01T03:00:00.000Z"}],"next":null}""")
        server.on("GET", "/v1/tasks/t1", """{"id":"t1","title":"긴 문서","status":"queued","createdAt":"2026-01-01T03:00:00.000Z","steps":[],"keepsCall":false}""")
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive)) {
                    ChatHomeScreen("피클", ChatState(), {}, { _, _ -> }, {})
                }
            }
        }
        rule.onNodeWithText("나의 피클").performClick()
        await("한 일")
        rule.onNodeWithText("한 일").performClick()
        await("긴 문서")
        rule.onNodeWithText("긴 문서").performClick()
        rule.waitUntil(5_000) {
            rule.waitForIdle()
            rule.onAllNodes(hasContentDescription("더 보기")).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithContentDescription("더 보기").performClick()
        server.on("GET", "/v1/tasks/t1", """{"id":"t1","title":"긴 문서","status":"done","createdAt":"2026-01-01T03:00:00.000Z","steps":[],"keepsCall":false}""")
        // 다시 앞에 오면 새로 읽는다.
        rule.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        rule.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        await("이미 끝나서 취소하지 못했어요")
    }

    @Test
    fun 컴퓨터가_열린_작업의_내역에서_브라우저를_열어_본다() {
        server.on("GET", "/v1/history", """{"items":[{"kind":"task","id":"t1","title":"맛집 찾기","status":"running","at":"2026-01-01T03:00:00.000Z"}],"next":null}""")
        server.on("GET", "/v1/tasks/t1", """{"id":"t1","title":"맛집 찾기","status":"running","createdAt":"2026-01-01T03:00:00.000Z","steps":[],"browserView":true}""")
        val viewed = mutableListOf<String>()
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive)) {
                    ChatHomeScreen("피클", ChatState(), {}, { _, _ -> }, {}, cards = CardsUi(takeover = TakeoverCardActions(canOpen = true, onView = { viewed += it })))
                }
            }
        }
        rule.onNodeWithText("나의 피클").performClick()
        await("한 일")
        rule.onNodeWithText("한 일").performClick()
        await("맛집 찾기")
        rule.onNodeWithText("맛집 찾기").performClick()
        await("브라우저 보기")
        rule.onNodeWithText("브라우저 보기").performClick()
        assertEquals(listOf("t1"), viewed)
    }
}

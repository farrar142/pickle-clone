package app.pickleclone

import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import kotlinx.coroutines.flow.MutableSharedFlow
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.proactive.KnownByPickle
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveReady
import app.pickleclone.ui.proactive.ProactiveUi
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class MemoriesScreenTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>(screenEffects())

    private val fake = FakeServer()
    private val events = MutableSharedFlow<ServerEvent.Proactive>(extraBufferCapacity = 1)

    @After
    fun down() = fake.shutdown()

    private fun show(factsEmpty: Boolean = false) {
        val api = PickleApi(fake.baseUrl)
        val sessions = SessionManager(api, InMemorySessionStore().apply { save(StoredSession("a", "r", "u1")) })
        val server = ProactiveServer(api, sessions, events)
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(ProactiveReady(memories = true), server)) {
                    KnownByPickle({ factsEmpty }) { Text("사실 목록") }
                }
            }
        }
    }

    private fun await(condition: () -> Boolean) = rule.waitUntil(5_000) {
        rule.waitForIdle()
        condition()
    }

    private fun awaitText(text: String) = await { rule.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }

    private fun requests(method: String) = fake.requests.filter { it.method == method }

    private fun secured() = rule.activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0

    private fun list(vararg rows: String) = fake.on("GET", "/v1/memories", """{"memories":[${rows.joinToString(",")}]}""")

    private val row = """{"id":"m1","kind":"interest","text":"달리기를 좋아함","source":"gmail","observedAt":"2026-12-20T03:00:00Z","confirmed":false}"""

    private fun openLearned() {
        fake.on("GET", "/v1/schedules", """{"schedules":[]}""")
        show()
        awaitText("메일·일정에서 알게 된 것")
        rule.onNodeWithText("메일·일정에서 알게 된 것").performClick()
    }

    @Test
    fun 기능이_꺼진_서버에서는_알려_준_것만_있다() {
        fake.on("GET", "/v1/schedules", """{"schedules":[],"disabled":true}""")
        show()
        await { fake.count("/v1/schedules") >= 1 }
        rule.onNodeWithText("사실 목록").assertExists()
        rule.onNodeWithText("메일·일정에서 알게 된 것").assertDoesNotExist()
        assertEquals(false, secured())
    }

    @Test
    fun 빈_상태() {
        list()
        openLearned()
        awaitText("아직 없어요")
        assertTrue(secured())
    }

    @Test
    fun 확인하고_지우고_확인_뒤에_모두_지운다() {
        list(row)
        fake.on("POST", "/v1/memories/m1/confirm", "{}")
        fake.on("DELETE", "/v1/memories/m1", "", 204)
        fake.on("DELETE", "/v1/memories", "", 204)
        openLearned()
        awaitText("달리기를 좋아함")
        rule.onNodeWithText("지메일 · 12월 20일").assertExists()

        list(row.replace("false", "true"))
        rule.onNodeWithText("맞아요").performClick()
        await { rule.onAllNodesWithText("맞아요").fetchSemanticsNodes().isEmpty() }
        assertEquals("/v1/memories/m1/confirm", requests("POST").single().path)

        rule.onNodeWithText("지메일 · 12월 20일 · 확인했어요").assertExists()

        rule.onNodeWithText("삭제").performClick()
        rule.onNodeWithText("이 기억을 삭제할까요?").assertExists()
        assertEquals(0, requests("DELETE").size)
        rule.onAllNodesWithText("삭제")[1].performClick()
        await { requests("DELETE").size == 1 }
        // 답을 받기 전의 단추는 눌리지 않는다.
        await { runCatching { rule.onNodeWithText("모두 삭제").assertIsEnabled() }.isSuccess }

        rule.onNodeWithText("모두 삭제").performClick()
        rule.onNodeWithText("메일·일정에서 알게 된 1개를 모두 삭제할까요?").assertExists()
        assertEquals(1, requests("DELETE").size)
        list()
        rule.onAllNodesWithText("모두 삭제")[1].performClick()
        awaitText("아직 없어요")
        assertEquals(listOf("/v1/memories/m1", "/v1/memories"), requests("DELETE").map { it.path })
    }

    @Test
    fun 다가오는_일은_그_일의_날짜를_보인다() {
        list(row.replace("\"confirmed\"", "\"date\":\"2026-12-24\",\"confirmed\""))
        openLearned()
        awaitText("지메일 · 12월 24일")
    }

    @Test
    fun 알려_준_것이_없으면_알게_된_것이_먼저_열린다() {
        fake.on("GET", "/v1/schedules", """{"schedules":[]}""")
        list(row)
        show(factsEmpty = true)
        awaitText("달리기를 좋아함")
    }

    @Test
    fun memory_updated_를_받으면_다시_읽는다() {
        list()
        openLearned()
        awaitText("아직 없어요")
        list(row)
        events.tryEmit(ServerEvent.Proactive(1, "memory.updated", kotlinx.serialization.json.JsonObject(emptyMap())))
        awaitText("달리기를 좋아함")
    }

    @Test
    fun 표시_있는_예외는_글_전체를_보이고_확인하거나_지운다() {
        fake.on("GET", "/v1/schedules", """{"schedules":[]}""")
        fake.on("GET", "/v1/rules", """{"rules":[{"id":"r1","text":"이 가게는 묻지 마","confirmable":true},{"id":"r2","text":"안 보이는 글자","confirmable":false}]}""")
        fake.on("POST", "/v1/rules/r1/confirm", "", 204)
        show()
        awaitText("이 가게는 묻지 마")
        rule.onNodeWithText("확인할 허락 예외").assertExists()
        rule.onNodeWithText("사실 목록").assertExists()
        assertEquals(1, rule.onAllNodesWithText("맞아요").fetchSemanticsNodes().size)

        fake.on("GET", "/v1/rules", """{"rules":[]}""")
        rule.onNodeWithText("맞아요").performClick()
        await { rule.onAllNodesWithText("확인할 허락 예외").fetchSemanticsNodes().isEmpty() }
        assertEquals("/v1/rules/r1/confirm", requests("POST").single().path)
    }

    @Test
    fun 비밀번호를_다시_정해_멈춘_예외는_따로_보이고_다시_켠다() {
        fake.on("GET", "/v1/schedules", """{"schedules":[]}""")
        fake.on("GET", "/v1/rules", """{"rules":[],"paused":[{"id":"r1","text":"이 가게는 묻지 마","confirmable":true}]}""")
        fake.on("POST", "/v1/rules/r1/resume", "", 204)
        show()
        awaitText("비밀번호를 다시 정해서 멈춘 허락 예외")
        rule.onNodeWithText("확인할 허락 예외").assertDoesNotExist()

        fake.on("GET", "/v1/rules", """{"rules":[],"paused":[]}""")
        rule.onNodeWithText("다시 켜기").performClick()
        await { rule.onAllNodesWithText("이 가게는 묻지 마").fetchSemanticsNodes().isEmpty() }
        assertEquals("/v1/rules/r1/resume", requests("POST").single().path)
    }
}

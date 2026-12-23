package kr.co.sandcorp.pickle

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.key
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performTextInput
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.interpreter.parseBundle
import kr.co.sandcorp.pickle.protocol.CardSnapshot
import kr.co.sandcorp.pickle.protocol.ChatItem
import kr.co.sandcorp.pickle.protocol.ChatState
import kr.co.sandcorp.pickle.protocol.ConnectionState
import kr.co.sandcorp.pickle.protocol.OlderHistory
import kr.co.sandcorp.pickle.ui.CardsUi
import kr.co.sandcorp.pickle.ui.ChatHomeScreen
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * 채팅 화면의 상태를 그린다. 늘 그려 보고, 그림 파일은 폴더를 줄 때만 남긴다:
 * ./gradlew :app:testProdDebugUnitTest --tests '*ChatScreenshotTest' -Ppickle.screenshotDir=<폴더> (android/ 기준)
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h800dp-xhdpi")
class ChatScreenshotTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val now = "2026-12-21T04:01:12.000Z"
    private var n = 0

    private fun item(role: String, kind: String, body: String, pending: Boolean = false, failed: Boolean = false): ChatItem {
        n++
        return ChatItem("m:$n", "$n", if (failed) "c$n" else null, role, kind, Json.parseToJsonElement(body).jsonObject, n.toLong(), pending, failed)
    }

    private fun mine(text: String, pending: Boolean = false, failed: Boolean = false) = item("user", "text", """{"text":"$text"}""", pending, failed)
    private fun said(text: String) = item("pickle", "text", """{"text":"$text"}""")
    private fun card(id: String, ref: String) = item("pickle", "card", """{"cardId":"$id","bundleRef":"$ref"}""")
    private fun file() = item("pickle", "file", """{"artifactId":"a1","name":"크리스마스 선물 후보 비교.md","mime":"text/markdown","size":3277}""")
    private fun snap(state: String) = CardSnapshot(Json.parseToJsonElement(state), 1)

    private val bundles = listOf("task-card-4" to "task-card@4", "permission-card" to "permission-card@1").associate { (file, ref) ->
        ref to parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/$file.bundle.json").readText())!!
    }

    private fun task(status: String, title: String, more: String = "") = snap("""{"title":"$title","status":"$status"$more}""")

    private val scenes: List<Triple<String, ChatState, String>> = listOf(
        Triple(
            "basic",
            ChatState(
                items = listOf(
                    card("t0", "task-card@4"), file(), mine("주말 실내 데이트 코스 3개 정리해 줘"),
                    said("좋아요. 비 와도 괜찮은 곳으로 골라서 코스 3개를 정리해 둘게요."), card("t1", "task-card@4"),
                ),
                cards = mapOf(
                    "t0" to task("succeeded", "크리스마스 선물 후보 비교", ""","finishedAt":"2026-12-21T03:49:00.000Z""""),
                    "t1" to task("running", "주말 실내 데이트 코스 3개", ""","currentLabel":"웹 둘러보는 중","startedAt":"2026-12-21T04:00:00.000Z""""),
                ),
                status = "웹 둘러보는 중",
                loaded = true,
                connection = ConnectionState.Online,
            ),
            "",
        ),
        Triple(
            "permission",
            ChatState(
                items = listOf(mine("가람마트에서 우유 2개랑 식빵 1개 주문해 줘"), card("t1", "task-card@4"), card("p1", "permission-card@1")),
                cards = mapOf(
                    "t1" to task("awaiting_permission", "장보기", ""","currentLabel":"허락을 기다리는 중""""),
                    "p1" to snap("""{"status":"open","requestId":"r1","title":"「가람마트」 주문","summary":"우유 2개, 식빵 1개 · 12,400원","options":[{"id":"ok","label":"주문하기","style":"primary"},{"id":"no","label":"주문하지 않기"}]}"""),
                ),
                loaded = true,
                connection = ConnectionState.Online,
            ),
            "",
        ),
        Triple(
            "choice-failed",
            ChatState(
                items = listOf(
                    item("pickle", "choice", """{"text":"저녁은 어디로 할까요?","options":[{"id":"a","title":"행복식당","description":"조용한 한식"},{"id":"b","title":"가람 파스타","description":"창가 자리"}],"selected":"b"}"""),
                    mine("예산은 1인 4만 원", pending = true), mine("우유는 1개 더 담아서 다시 해 줘", failed = true),
                ),
                loaded = true,
                connection = ConnectionState.Online,
                older = OlderHistory.Failed,
            ),
            "",
        ),
        Triple("card-number", ChatState(items = listOf(mine("결제는 이 카드로 해")), loaded = true, connection = ConnectionState.Online), "4111 1111 1111 1111"),
        Triple("loading", ChatState(), ""),
    )

    private fun save(name: String) {
        rule.waitForIdle()
        val view = rule.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        val dir = System.getProperty("pickle.screenshotDir").orEmpty()
        if (dir.isEmpty()) return
        File(dir).mkdirs()
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun shootAll(theme: String) {
        var shown by mutableStateOf(0)
        rule.setContent {
            PickleTheme {
                key(shown) { ChatHomeScreen("콩이", scenes[shown].second, {}, { _, _ -> }, {}, cards = CardsUi(bundles, now)) }
            }
        }
        scenes.forEachIndexed { i, (name, _, typed) ->
            shown = i
            rule.waitForIdle()
            if (typed.isNotEmpty()) rule.onNodeWithContentDescription("메시지를 입력하세요").performTextInput(typed)
            save("chat-$name-$theme")
        }
    }

    @Test
    fun 밝은_화면() = shootAll("light")

    @Test
    @Config(qualifiers = "+night")
    fun 어두운_화면() = shootAll("dark")
}

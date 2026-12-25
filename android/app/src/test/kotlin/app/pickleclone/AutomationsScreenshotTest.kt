package app.pickleclone

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.proactive.BubbleExtras
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveReady
import app.pickleclone.ui.proactive.ProactiveUi
import app.pickleclone.ui.proactive.SchedulesScreen
import java.io.File
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * 자동화가 든 「예약한 작업」과 말풍선을 그린다. 그림 파일은 폴더를 줄 때만 남긴다:
 * ./gradlew :app:testProdDebugUnitTest --tests '*AutomationsScreenshotTest' -Ppickle.screenshotDir=<폴더> (android/ 기준)
 */
@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xhdpi")
class AutomationsScreenshotTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>(screenEffects())

    private val server = FakeServer()
    private val harness = Harness(server).apply { store.save(StoredSession("a", "r", "u1")) }
    private val proactive = ProactiveServer(harness.api, harness.sessions, MutableSharedFlow<ServerEvent.Proactive>())

    @After
    fun down() = server.shutdown()

    private fun show(content: @Composable () -> Unit) = rule.setContent {
        PickleTheme {
            CompositionLocalProvider(LocalProactive provides ProactiveUi(ProactiveReady(schedules = true), proactive)) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { content() }
            }
        }
    }

    private fun await(text: String) = rule.waitUntilAtLeastOneExists(hasText(text, substring = true), 5_000)

    private fun shoot(name: String) {
        rule.waitForIdle()
        val view = rule.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        val dir = System.getProperty("pickle.screenshotDir").orEmpty()
        if (dir.isEmpty()) return
        File(dir).mkdirs()
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private val price =
        """{"id":"a1","title":"운동화 값","triggerType":"web","condition":"50,000원 아래","action":"notify","instruction":"이 상품 5만원 아래로 내려가면 알려 줘","state":"on","nextCheckAt":"2999-01-01T00:00:00Z","version":1,"ringAtNight":false,"below":50000,"url":"https://shop.example.test/products/very-long-name-1234567890","page":"「가볍게 달리는 러닝화 남녀공용 여러 색상 …」"}"""

    private fun routes() {
        server.on("GET", "/v1/schedules", """{"schedules":[{"id":"s1","kind":"task","madeBy":"user","title":"장보기","instruction":"장 볼 것 챙겨 줘","rule":{"every":"weekly","weekday":6,"time":"10:00"},"nextAt":"2999-01-01T00:00:00Z","state":"on","version":1}]}""")
        server.on(
            "GET",
            "/v1/automations",
            """{"automations":[$price,
            {"id":"a2","title":"아침 뉴스","triggerType":"cycle","condition":"평일 09:00","action":"task","instruction":"아침 뉴스 정리해 줘","state":"on","nextCheckAt":"2999-01-01T00:00:00Z","version":1,"ringAtNight":false,"cycle":{"every":"weekdays","time":"09:00"}},
            {"id":"a3","title":"면접 메일","triggerType":"mail","condition":"면접 메일","action":"event_card","instruction":"일정에 넣어 줘","state":"on","waiting":"reauth","nextCheckAt":null,"version":1,"ringAtNight":false},
            {"id":"a4","title":"주문 상태","triggerType":"web","condition":"주문 상태가 바뀌면","action":"notify","instruction":"알려 줘","state":"paused","pausedReason":"login","nextCheckAt":null,"version":1,"ringAtNight":false}]}""",
        )
        server.on("GET", "/v1/automations/a1/runs", """{"runs":[{"id":"r1","at":"2026-12-23T23:00:00Z","status":"delivered"},{"id":"r2","at":"2026-12-22T23:00:00Z","status":"held"}]}""")
    }

    private fun screens(suffix: String) {
        routes()
        show { SchedulesScreen {} }
        await("운동화 값")
        shoot("automation-list$suffix")
        rule.onNodeWithText("운동화 값").performClick()
        await("알렸어요")
        shoot("automation-detail$suffix")
        rule.onNodeWithText("수정").performClick()
        shoot("automation-edit$suffix")
    }

    private fun bubbles(suffix: String) {
        routes()
        fun item(n: Int, id: String, card: String, text: String) =
            ChatItem("m:$n", "$n", null, "pickle", "text", JsonObject(mapOf("text" to JsonPrimitive(text), "automationId" to JsonPrimitive(id), "automationCard" to JsonPrimitive(card))), n.toLong())
        show {
            Column(Modifier.padding(PickleTheme.spacing.screenHorizontal)) {
                BubbleExtras(item(1, "a1", "made", "지켜볼게요"))
                BubbleExtras(item(2, "a4", "login", "로그인이 풀렸어요"))
            }
        }
        await("이어서 로그인")
        await("지우기")
        shoot("automation-bubbles$suffix")
    }

    @Test
    fun 화면() = screens("")

    @Test
    @Config(qualifiers = "+night")
    fun 어두운_화면() = screens("-dark")

    @Test
    @Config(qualifiers = "w320dp-h1400dp-xhdpi", fontScale = 2f)
    fun 큰_글씨_좁은_화면() = screens("-large")

    @Test
    fun 말풍선() = bubbles("")

    @Test
    @Config(qualifiers = "w320dp-h1400dp-night-xhdpi", fontScale = 2f)
    fun 말풍선_큰_글씨_좁은_어두운_화면() = bubbles("-large-dark")
}

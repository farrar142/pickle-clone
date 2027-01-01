package app.pickleclone

import androidx.compose.ui.test.TouchInjectionScope
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.swipe
import androidx.compose.ui.test.performTouchInput
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonObject
import app.pickleclone.protocol.ChatItem
import android.Manifest
import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextInputSelection
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import app.pickleclone.designsystem.PickleShapes
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.AttachmentLibrary
import app.pickleclone.protocol.AttachmentTray
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.ConnectionState
import app.pickleclone.protocol.DictationServer
import app.pickleclone.protocol.DictationSession
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.PcmRecorder
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.AttachmentUi
import app.pickleclone.ui.COMPOSER_TAG
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.LocalAttachments
import app.pickleclone.ui.dictation.DictationUi
import app.pickleclone.ui.dictation.LocalDictation
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * 채팅 입력칸의 한 줄·여러 줄 배치. 그림 파일은 폴더를 줄 때만 남긴다:
 * ./gradlew :app:testProdDebugUnitTest --tests '*ChatInputTest' -Ppickle.screenshotDir=<폴더> (android/ 기준)
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "+w360dp-h800dp-xhdpi")
class ChatInputTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private var fontScale by mutableStateOf(1f)

    private val server = FakeServer()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)

    private var heard = ""
    private val sent = mutableListOf<String>()

    private val dictationServer = object : DictationServer {
        override suspend fun session(lang: String): ApiResult<DictationSession> = ApiResult.Ok(DictationSession(mode = "server"))

        override suspend fun transcribe(lang: String, pcm: ByteArray): ApiResult<String> = ApiResult.Ok(heard)
    }

    private val recorder = object : PcmRecorder {
        override fun start(onLevel: (Float) -> Unit, onChunk: (ByteArray) -> Unit) = true

        override fun stop() = ByteArray(32_000)

        override fun cancel() = Unit
    }

    @Before
    fun setUp() {
        shadowOf(ApplicationProvider.getApplicationContext<Application>()).grantPermissions(Manifest.permission.RECORD_AUDIO)
    }

    @After
    fun tearDown() {
        scope.cancel()
        server.shutdown()
    }

    /** 「+」와 마이크까지 다 있는 입력칸. */
    private fun show() {
        val api = PickleApi(server.baseUrl)
        val sessions = SessionManager(api, InMemorySessionStore().also { it.save(StoredSession("a", "r", "u1")) })
        val library = AttachmentLibrary(api, sessions)
        val tray = AttachmentTray(api, sessions, scope, library)
        rule.setContent {
            CompositionLocalProvider(
                LocalDensity provides Density(LocalDensity.current.density, fontScale),
                LocalAttachments provides AttachmentUi(tray, library),
                LocalDictation provides DictationUi(dictationServer, recorder),
            ) {
                PickleTheme { ChatHomeScreen("콩이", ChatState(loaded = true, connection = ConnectionState.Online), { sent += it }, { _, _ -> }, {}) }
            }
        }
    }

    private fun button(label: String): Rect = rule.onNodeWithContentDescription(label).fetchSemanticsNode().boundsInRoot

    private fun field() = rule.onNode(hasSetTextAction())
    private fun box(): Rect = rule.onNodeWithTag(COMPOSER_TAG).fetchSemanticsNode().boundsInRoot
    private fun text(): Rect = field().fetchSemanticsNode().boundsInRoot
    private fun send(): Rect = rule.onNodeWithContentDescription("보내기", useUnmergedTree = false).fetchSemanticsNode().boundsInRoot
    private fun multiline() = send().top >= text().bottom - 0.5f
    private fun selection() = field().fetchSemanticsNode().config[SemanticsProperties.TextSelectionRange]

    /** 점이 입력칸의 둥근 모양 안에 있다. */
    private fun inside(point: Offset): Boolean {
        val box = box()
        val outline = PickleShapes().composer.createOutline(box.size, LayoutDirection.Ltr, rule.density) as Outline.Rounded
        val r = outline.roundRect.topLeftCornerRadius.x
        if (!box.inflate(0.5f).contains(point)) return false
        val cx = point.x.coerceIn(box.left + r, box.right - r)
        val cy = point.y.coerceIn(box.top + r, box.bottom - r)
        return (point - Offset(cx, cy)).getDistance() <= r + 0.5f
    }

    private fun assertTextInside() = text().let { for (p in listOf(it.topLeft, it.topRight, it.bottomLeft, it.bottomRight)) assertTrue("글 자리의 모서리 $p 가 칸 ${box()} 밖", inside(p)) }

    private fun px(dp: Int) = with(rule.density) { dp.dp.toPx() }

    @Test
    fun 마이크를_길게_눌러_말하고_놓으면_보내고_위로_밀면_취소한다() {
        show()
        // 처음 안내를 본 뒤부터 길게 누를 수 있다.
        rule.onNodeWithContentDescription("받아쓰기").performClick()
        rule.onNodeWithText("확인").performClick()
        rule.onNodeWithText("취소").performClick()
        heard = "우유 사 줘"
        fun hold(then: TouchInjectionScope.() -> Unit) {
            rule.onNodeWithContentDescription("받아쓰기").performTouchInput { down(center) }
            rule.mainClock.advanceTimeBy(1_000)
            rule.onNodeWithText("놓으면 보내요", substring = true).assertExists()
            rule.onNodeWithContentDescription("받아쓰기").performTouchInput(then)
            rule.waitForIdle()
        }
        hold {
            moveBy(Offset(0f, -px(120)))
            up()
        }
        assertEquals(emptyList<String>(), sent)
        hold { up() }
        assertEquals(listOf("우유 사 줘"), sent)
    }

    @Test
    fun 네_줄이면_글이_둥근_칸_안에_있고_버튼은_글_아래다() {
        show()
        assertEquals(px(48), box().height, 1f)
        assertTrue(!multiline())

        field().performTextInput("첫 줄\n둘째 줄\n셋째 줄\n넷째 줄")

        assertTextInside()
        assertTrue("보내기가 글 아래가 아니다", multiline())
        assertTrue("글이 칸 폭을 거의 다 쓰지 않는다", text().width >= box().width - px(36))
        assertEquals("버튼은 바닥에 붙는다", box().bottom, send().bottom, 1f)
        assertTrue("「+」는 아래 줄 왼쪽", button("첨부").let { it.top >= text().bottom - 0.5f && it.left - box().left < px(8) })
        assertTrue("마이크는 보내기 왼쪽", button("받아쓰기").let { it.top == send().top && it.right <= send().left + 0.5f })
    }

    @Test
    fun 한_줄이면_더하기_글_마이크_보내기가_한_줄이다() {
        show()
        field().performTextInput("안녕")
        val row = listOf(button("첨부"), text(), button("받아쓰기"), send())
        row.zipWithNext().forEach { (a, b) -> assertTrue("왼쪽부터 놓인다: $row", a.right <= b.left + 0.5f) }
        row.forEach { assertEquals("가운데 높이가 같다: $row", box().center.y, it.center.y, 1f) }
    }

    @Test
    fun 그림_받아쓰기_중() {
        show()
        rule.onNodeWithContentDescription("받아쓰기").performClick()
        rule.onNodeWithText("확인").performClick()
        rule.onNodeWithText("중지").assertExists()
        save("input-dictating-light")
    }

    @Test
    fun 여섯_줄부터는_더_늘지_않는다() {
        show()
        field().performTextInput(List(6) { "줄" }.joinToString("\n"))
        val six = box().height
        field().performTextReplacement(List(10) { "줄" }.joinToString("\n"))
        assertEquals(six, box().height, 1f)
        assertTextInside()
    }

    @Test
    fun 배치가_바뀌어도_초점과_커서가_남고_지우면_한_줄로_돌아온다() {
        show()
        field().performClick()
        field().performTextInput("가나")
        var typed = 2
        while (!multiline()) {
            check(typed++ < 80) { "여러 줄로 바뀌지 않는다" }
            field().performTextInput("다")
            field().assertIsFocused()
            assertEquals(TextRange(typed), selection())
        }
        // 경계에서 한 글자를 빼고 넣는다. 커서는 끝이 아닌 곳에 둔다.
        field().performTextReplacement("가".repeat(typed - 1))
        assertTrue(!multiline())
        field().performTextInputSelection(TextRange(1))
        field().performTextInput("나")
        assertTrue(multiline())
        field().assertIsFocused()
        assertEquals(TextRange(2), selection())

        field().performTextReplacement("")
        assertTrue(!multiline())
        assertEquals(px(48), box().height, 1f)
    }

    private fun save(name: String) {
        rule.waitForIdle()
        val dir = System.getProperty("pickle.screenshotDir").orEmpty()
        if (dir.isEmpty()) return
        val view = rule.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(dir).mkdirs()
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun shoot(theme: String) {
        show()
        val scenes = listOf(
            "one-line" to "내일 일정 알려 줘",
            "long" to "이번 주말에 비가 와도 괜찮은 실내 데이트 코스를 세 개 정리해서 알려 줘",
            "newlines" to "장보기 목록\n우유 2개\n식빵 1개\n계란 한 판\n사과",
            "ten-lines" to (1..10).joinToString("\n") { "${it}번째 줄" },
        )
        for ((name, value) in scenes) {
            field().performTextReplacement(value)
            save("input-$name-$theme")
        }
        fontScale = 2f
        field().performTextReplacement("장보기 목록\n우유 2개\n식빵 1개\n계란 한 판")
        rule.waitForIdle()
        assertTextInside()
        save("input-large-$theme")
    }

    @Test
    fun 그림_밝은_화면() = shoot("light")

    @Test
    @Config(qualifiers = "+night")
    fun 그림_어두운_화면() = shoot("dark")

    @Test
    fun 채팅_목록을_끌면_키보드가_내려가고_마지막_말이_보인다() {
        val items = (1..30).map { ChatItem("m:$it", "$it", null, "pickle", "text", JsonObject(mapOf("text" to JsonPrimitive("말 $it"))), it.toLong()) }
        rule.setContent { PickleTheme { ChatHomeScreen("콩이", ChatState(loaded = true, connection = ConnectionState.Online, items = items), {}, { _, _ -> }, {}) } }
        field().performClick()
        field().assertIsFocused()
        rule.onNodeWithText("말 29").performTouchInput { swipe(center, center + Offset(0f, 60f)) }
        rule.waitForIdle()
        field().assertIsNotFocused()
        rule.onNodeWithText("말 30").assertIsDisplayed()
    }
}

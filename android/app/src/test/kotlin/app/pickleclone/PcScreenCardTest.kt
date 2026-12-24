package app.pickleclone

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.CardSnapshot
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.ConnectionState
import app.pickleclone.protocol.PcCommand
import app.pickleclone.protocol.PcLinks
import app.pickleclone.protocol.PcPairConfirm
import app.pickleclone.protocol.PcPairFound
import app.pickleclone.protocol.PcRecord
import app.pickleclone.protocol.PcStore
import app.pickleclone.protocol.PcView
import app.pickleclone.protocol.PcsService
import app.pickleclone.protocol.PhoneKey
import app.pickleclone.protocol.SignedPcCap
import app.pickleclone.protocol.base64Url
import app.pickleclone.ui.CardsUi
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.LocalPcs
import app.pickleclone.ui.PcLockedCard
import app.pickleclone.ui.PcUi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest

private const val NOW = "2026-12-24T04:00:00.000Z"
private const val LATER = 1_798_171_200_000L

/**
 * 화면 조작의 카드(명세 10 §5·§7). 값은 모두 가짜다. 그림 파일은 폴더를 줄 때만 남긴다:
 * ./gradlew :app:testProdDebugUnitTest --tests '*PcScreenCardTest' -Ppickle.screenshotDir=<폴더> (android/ 기준)
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h800dp-xhdpi")
class PcScreenCardTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>(screenEffects())

    /** 가짜 창 그림: 제목 띠, 글 칸, 「보내기」 단추. */
    private val window: ByteArray by lazy {
        val bitmap = Bitmap.createBitmap(640, 400, Bitmap.Config.ARGB_8888)
        Canvas(bitmap).apply {
            drawColor(Color.WHITE)
            drawRect(0f, 0f, 640f, 48f, Paint().apply { color = Color.LTGRAY })
            drawRect(24f, 80f, 616f, 300f, Paint().apply { color = Color.rgb(240, 240, 240) })
            drawRect(496f, 328f, 616f, 376f, Paint().apply { color = Color.GRAY })
        }
        ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    }

    private class Server : PcsService {
        val approved = mutableListOf<String>()
        var picture: ByteArray? = null
        var fetched = 0

        override suspend fun approve(requestId: String, nonce: String, signature: String): ApiResult<Unit> = ApiResult.Ok(Unit).also { approved += signature }
        override suspend fun preview(id: String): ApiResult<ByteArray> {
            fetched++
            return picture?.let { ApiResult.Ok(it) } ?: ApiResult.Failure(404, null)
        }
        override suspend fun list(): ApiResult<List<PcView>> = error("안 쓴다")
        override suspend fun lookup(codeHash: String): ApiResult<PcPairFound> = error("안 쓴다")
        override suspend fun confirm(request: PcPairConfirm): ApiResult<Unit> = error("안 쓴다")
        override suspend fun rename(id: String, name: String): ApiResult<Unit> = error("안 쓴다")
        override suspend fun setCap(id: String, cap: SignedPcCap): ApiResult<Unit> = error("안 쓴다")
        override suspend fun delete(id: String): ApiResult<Unit> = error("안 쓴다")
        override suspend fun commands(id: String): ApiResult<List<PcCommand>> = error("안 쓴다")
        override suspend fun taskOf(cardId: String): ApiResult<String> = error("안 쓴다")
        override suspend fun stop(taskId: String): ApiResult<Unit> = error("안 쓴다")
    }

    private val server = Server()
    private val store = object : PcStore {
        val record = PcRecord("pc-1", "거실", "PCKEY", "PHONE", "user-1", "ask_always", 1, 0)
        override fun get(id: String) = record.takeIf { id == it.id }
        override fun put(record: PcRecord) = Unit
        override fun remove(id: String) = Unit
        override fun isEmpty() = false
    }
    private val key = object : PhoneKey {
        override val publicKey = "PHONE"
        override fun sign(text: String) = text
    }
    private val ui = PcUi(PcLinks(server, key, store, { "시험 사용자" }))
    private val answered = mutableListOf<Pair<String, String>>()

    private fun show(tool: String, screen: String, status: String = "open", more: String = "") {
        val ref = "permission-card@2"
        val state = """{"requestId":"req-1","status":"$status","title":"서버가 준 제목","rows":[],"options":[{"id":"deny","label":"거절"}],
            "pc":{"pcId":"pc-1","taskId":"task-1","seq":3,"tool":"$tool","input":{"ref":"e1","effect":"send"},"folder":"","reasons":["send","tainted"],"nonce":"fake-nonce","expiresAt":$LATER,"screen":$screen}$more}"""
        val item = ChatItem("m:m1", "m1", null, "pickle", "card", Json.parseToJsonElement("""{"cardId":"c1","bundleRef":"$ref"}""").jsonObject, 1)
        val chat = ChatState(items = listOf(item), loaded = true, cards = mapOf("c1" to CardSnapshot(Json.parseToJsonElement(state), 1)), connection = ConnectionState.Online)
        val bundle = parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/permission-card.bundle.json").readText())!!
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalPcs provides ui) {
                    ChatHomeScreen(
                        "콩이", chat, {}, { _, _ -> }, {},
                        cards = CardsUi(mapOf(ref to bundle), NOW, onAnswerPermission = { id, option -> answered += id to option }, holdMillis = 0),
                    )
                }
            }
        }
        rule.waitForIdle()
    }

    private val location = "C:\\\\Program Files\\\\Example Software\\\\Example Memo\\\\memo.exe"

    private val grant = """{"kind":"app-grant","app":{"kind":"signed","signer":"CN=Example Software","path":"$location"},
        "name":"예시 메모","publisher":"Example Software","location":"$location"}"""

    private fun sha(bytes: ByteArray) = base64Url(MessageDigest.getInstance("SHA-256").digest(bytes))

    private fun act(sha256: String = sha(window)) = """{"kind":"screen-act","appId":"app-1","program":"예시 메신저","windowTitle":"동호회 대화방\n가짜 줄",
        "target":"보내기","fields":[{"name":"메시지 입력","value":"이번 주 모임은 토요일 두 시예요"},{"name":"","value":""}],
        "selected":["동호회 대화방"],"typed":"장소는 지난번과 같아요","preview":{"id":"p1","sha256":"$sha256","rect":[496,328,120,48]}}"""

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

    private fun see(text: String) = rule.onNodeWithText(text, substring = true, useUnmergedTree = true).performScrollTo().assertIsDisplayed()

    private fun button(label: String) = rule.onNodeWithText(label)

    private fun walkGrant(suffix: String) {
        show("screen_use", grant)
        button("「거실」에서 이 프로그램을 다뤄도 될까요?").assertExists()
        button("서버가 준 제목").assertDoesNotExist()
        see("예시 메모")
        save("screen-01-grant-top$suffix")
        see("memo.exe")
        see("이 프로그램의 창을 보고 누르고 적어요")
        see("이 프로그램 안에서 할 수 있는 일은 피클도 할 수 있어요")
        button("하지 않기").performScrollTo()
        save("screen-02-grant-bottom$suffix")
    }

    @Test
    fun 허락_카드는_서명하는_값으로_그리고_그_글에_서명한다() {
        walkGrant("")
        button("허락").assertIsEnabled().performClick()
        rule.waitUntil(5_000) { server.approved.size == 1 }
        assertTrue(server.approved.single().startsWith("pickle.pc.v1.app-grant\n[\"pc-1\",[\"signed\",\"CN=Example Software\","))
        assertTrue(server.approved.single().endsWith("\"fake-nonce\",$LATER]"))
        rule.onNodeWithText("반영을 기다리는 중").assertExists()
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp-night-xhdpi", fontScale = 2f)
    fun 허락_카드는_어두운_큰_글씨_좁은_화면에서도_다_읽힌다() {
        walkGrant("-large-dark")
        button("허락").assertIsDisplayed()
    }

    @Test
    fun 서명_없는_꾸러미_앱은_게시자_없음을_보이고_위치_칸이_없다() {
        show("screen_use", """{"kind":"app-grant","app":{"kind":"package","family":"Example.Notes_abc"},"name":"예시 노트","publisher":"","location":""}""")
        see("게시자 없음")
        rule.onNodeWithText("위치").assertDoesNotExist()
        save("screen-03-grant-package")
    }

    private fun walkAct(suffix: String) {
        server.picture = window
        show("screen_press", act())
        // 그림이 늦게 들어오면 내려 둔 화면이 밀린다. 먼저 기다린다.
        rule.waitUntil(5_000) { rule.onAllNodes(hasContentDescription("창 그림")).fetchSemanticsNodes().isNotEmpty() }
        button("「거실」에서 눌러도 될까요?").assertExists()
        see("보내기 · 바깥 글을 읽음")
        see("동호회 대화방 가짜 줄")
        save("screen-04-act-top$suffix")
        // 원문 상자 안의 글은 상자가 먼저 밀리므로, 화면은 칸의 이름으로 내린다.
        see("글 칸 · 메시지 입력")
        rule.onNodeWithText("이번 주 모임은 토요일 두 시예요", useUnmergedTree = true).assertExists()
        see("(비어 있음)")
        see("적을 글")
        rule.onNodeWithText("장소는 지난번과 같아요", useUnmergedTree = true).assertExists()
        save("screen-05-act-middle$suffix")
        rule.onNodeWithContentDescription("창 그림").performScrollTo()
        save("screen-06-act-picture$suffix")
        button("하지 않기").performScrollTo()
        save("screen-07-act-bottom$suffix")
    }

    @Test
    fun 보내기_전_카드는_보이는_값_전부와_그림_해시에_서명한다() {
        walkAct("")
        button("실행").assertIsEnabled().performClick()
        rule.waitUntil(5_000) { server.approved.size == 1 }
        val signed = server.approved.single()
        assertTrue(signed.startsWith("pickle.pc.v1.screen-act\n[\"pc-1\",\"task-1\",3,\"screen_press\","))
        assertTrue(signed.contains("""["send","tainted"],"app-1","예시 메신저","동호회 대화방\n가짜 줄","보내기""""))
        assertTrue(signed.contains("""["${sha(window)}",496,328,120,48]"""))
    }

    @Test
    fun 그림은_눌러_크게_본다() {
        server.picture = window
        show("screen_press", act())
        rule.waitUntil(5_000) { rule.onAllNodes(hasContentDescription("창 그림")).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithContentDescription("창 그림").performScrollTo().performClick()
        assertEquals(2, rule.onAllNodes(hasContentDescription("창 그림")).fetchSemanticsNodes().size)
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp-night-xhdpi", fontScale = 2f)
    fun 보내기_전_카드는_어두운_큰_글씨_좁은_화면에서도_다_읽힌다() {
        walkAct("-large-dark")
        button("하지 않기").assertIsDisplayed()
    }

    @Test
    fun 그림이_서명에_담긴_것과_다르면_거절만_할_수_있다() {
        server.picture = window
        show("screen_press", act(sha256 = "다른-해시"))
        rule.waitUntil(5_000) { rule.onAllNodes(hasText("창 그림을 확인하지 못했어요")).fetchSemanticsNodes().isNotEmpty() }
        button("실행").assertDoesNotExist()
        rule.onNodeWithContentDescription("창 그림").assertDoesNotExist()
        save("screen-08-act-no-picture")
        button("하지 않기").performScrollTo().performClick()
        assertEquals(listOf("req-1" to "deny"), answered)
    }

    @Test
    fun 그림을_받는_동안에는_승인하지_못한다() {
        rule.mainClock.autoAdvance = false
        show("screen_press", act())
        button("실행").assertIsNotEnabled()
    }

    @Test
    fun 모르는_화면_카드는_거절만_할_수_있다() {
        show("screen_press", """{"kind":"screen-new"}""")
        button("앱을 업데이트해 주세요").assertExists()
        button("실행").assertDoesNotExist()
        button("하지 않기").assertExists()
    }

    @Test
    fun 끝난_카드는_결과만_남고_그림을_받지_않는다() {
        show("screen_press", act(), status = "answered", more = ""","resultText":"하지 않았어요","result":"no"""")
        button("하지 않았어요").assertExists()
        button("하지 않기").assertDoesNotExist()
        rule.onNodeWithContentDescription("창 그림").assertDoesNotExist()
        assertEquals(0, server.fetched)
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp-xhdpi", fontScale = 2f)
    fun 잠김_카드의_틀() {
        val chosen = mutableListOf<String>()
        rule.setContent { PickleTheme { PcLockedCard(true, { chosen += "resume" }, { chosen += "stop" }) } }
        save("screen-09-locked-large")
        button("이어서").performClick()
        button("그만두기").performClick()
        assertEquals(listOf("resume", "stop"), chosen)
    }
}

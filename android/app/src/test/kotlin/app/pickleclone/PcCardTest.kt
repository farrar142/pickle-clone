package app.pickleclone

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasAnyChild
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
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
import app.pickleclone.ui.CardsUi
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.LocalPcs
import app.pickleclone.ui.PcUi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

private const val NOW = "2026-12-24T04:00:00.000Z"
private const val LATER = 1_798_171_200_000L

/**
 * 채팅의 내 PC 카드. 그림 파일은 폴더를 줄 때만 남긴다:
 * ./gradlew :app:testProdDebugUnitTest --tests '*PcCardTest' -Ppickle.screenshotDir=<폴더> (android/ 기준)
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "+w360dp-h800dp-xhdpi")
class PcCardTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private class Server : PcsService {
        val approved = mutableListOf<String>()
        val stopped = mutableListOf<String>()

        override suspend fun approve(requestId: String, nonce: String, signature: String): ApiResult<Unit> = ApiResult.Ok(Unit).also { approved += signature }
        override suspend fun taskOf(cardId: String): ApiResult<String> = ApiResult.Ok("task-of-$cardId")
        override suspend fun stop(taskId: String): ApiResult<Unit> = ApiResult.Ok(Unit).also { stopped += taskId }
        override suspend fun list(): ApiResult<List<PcView>> = error("안 쓴다")
        override suspend fun lookup(codeHash: String): ApiResult<PcPairFound> = error("안 쓴다")
        override suspend fun confirm(request: PcPairConfirm): ApiResult<Unit> = error("안 쓴다")
        override suspend fun rename(id: String, name: String): ApiResult<Unit> = error("안 쓴다")
        override suspend fun setCap(id: String, cap: SignedPcCap): ApiResult<Unit> = error("안 쓴다")
        override suspend fun delete(id: String): ApiResult<Unit> = error("안 쓴다")
        override suspend fun commands(id: String): ApiResult<List<PcCommand>> = error("안 쓴다")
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

    private fun bundle(name: String) = parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/$name.bundle.json").readText())!!

    private fun show(ref: String, state: String, fixture: String = ref.substringBefore('@')) {
        val item = ChatItem("m:m1", "m1", null, "pickle", "card", Json.parseToJsonElement("""{"cardId":"c1","bundleRef":"$ref"}""").jsonObject, 1)
        val chat = ChatState(items = listOf(item), loaded = true, cards = mapOf("c1" to CardSnapshot(Json.parseToJsonElement(state), 1)), connection = ConnectionState.Online)
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalPcs provides ui) {
                    ChatHomeScreen(
                        "콩이", chat, {}, { _, _ -> }, {},
                        cards = CardsUi(mapOf(ref to bundle(fixture)), NOW, onAnswerPermission = { id, option -> answered += id to option }, holdMillis = 0),
                    )
                }
            }
        }
        rule.waitForIdle()
    }

    private fun card(input: String, pcId: String = "pc-1", tool: String = "pc_run", more: String = "", reasons: String = "\"install\",\"tainted\",\"새 까닭\"", pcMore: String = "", folder: String = "C:\\\\Users\\\\fake\\\\피클") = show(
        "permission-card@2",
        """{"requestId":"req-1","status":"open","title":"서버가 준 제목","rows":[],"options":[{"id":"deny","label":"거절"}],
            "pc":{"pcId":"$pcId","taskId":"task-1","seq":3,"tool":"$tool","input":$input,"folder":"$folder","reasons":[$reasons],"nonce":"fake-nonce","expiresAt":$LATER$pcMore}$more}""",
        "permission-card",
    )

    private val longCommand = (1..40).joinToString("\\n") { "echo step $it" } + "\\nrm -rf build"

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

    private fun scrollToEnd(part: String) {
        rule.onNode(hasScrollAction() and hasAnyChild(hasText(part, substring = true)), useUnmergedTree = true)
            .performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, 100_000f) }
        rule.waitForIdle()
    }

    private fun approveButton() = rule.onNodeWithText("실행")

    private fun walk(suffix: String) {
        card("""{"command":"$longCommand","explain":"빌드 폴더를 비울게요","cwd":"C:\\Users\\fake\\프로젝트"}""")
        rule.onNodeWithText("「거실」에서 실행할까요?").assertExists()
        rule.onNodeWithText("설치 · 바깥 글을 읽음 · 확인이 필요해요").assertExists()
        rule.onNodeWithText("서버가 준 제목").assertDoesNotExist()
        approveButton().assertIsNotEnabled()
        save("pccard-01-top$suffix")
        rule.onNodeWithText("하지 않기").performScrollTo()
        save("pccard-02-bottom$suffix")
        approveButton().assertIsNotEnabled()
        scrollToEnd("echo step 1")
        rule.onNodeWithText("echo step 1↵", substring = true, useUnmergedTree = true).performScrollTo()
        save("pccard-03-end$suffix")
        approveButton().assertIsEnabled()
    }

    @Test
    fun 긴_명령은_끝까지_본_뒤에_승인하고_폰_열쇠로_서명한다() {
        walk("")
        approveButton().performScrollTo().performClick()
        rule.waitUntil(5_000) { server.approved.size == 1 }
        assertTrue(server.approved.single().startsWith("pickle.pc.v1.approve\n[\"pc-1\",\"task-1\",3,\"pc_run\","))
        rule.onNodeWithText("반영을 기다리는 중").assertExists()
        approveButton().assertDoesNotExist()
        assertEquals(emptyList<Pair<String, String>>(), answered)
    }

    @Test
    @Config(qualifiers = "+w320dp-h640dp-night-xhdpi", fontScale = 2f)
    fun 어두운_큰_글씨_좁은_화면() = walk("-large-dark")

    @Test
    fun 바깥_글_때문에_묻는_카드는_풀린다는_한_줄을_보이고_번호까지_서명한다() {
        card("""{"command":"dir"}""", pcMore = ""","outside":100""")
        rule.onNodeWithText("「실행」하면 지금까지 읽은 바깥 글과 이 일에서 더 읽는 글로는 다시 묻지 않아요").assertExists()
        save("pccard-07-release")
        approveButton().performScrollTo().performClick()
        rule.waitUntil(5_000) { server.approved.size == 1 }
        assertTrue(server.approved.single().startsWith("pickle.pc.v1.approve-release\n"))
        assertTrue(server.approved.single().endsWith(",100]"))
    }

    @Test
    fun 까닭에_바깥_글이_없으면_번호가_와도_풀지_않는다() {
        card("""{"command":"dir"}""", reasons = "\"install\"", pcMore = ""","outside":100""")
        rule.onNodeWithText("다시 묻지 않아요", substring = true).assertDoesNotExist()
        approveButton().performScrollTo().performClick()
        rule.waitUntil(5_000) { server.approved.size == 1 }
        assertTrue(server.approved.single().startsWith("pickle.pc.v1.approve\n"))
    }

    @Test
    fun 비밀을_넣는_명령은_이름과_경고를_보이고_다른_글로_서명한다() {
        card("""{"command":"deploy","secrets":[{"name":"배포 토큰","env":"DEPLOY_TOKEN"}]}""", reasons = "\"secrets\"")
        rule.onNodeWithText("명령이 이 값을 볼 수 있고 파일에 남길 수 있어요").assertExists()
        rule.onNodeWithText("배포 토큰 → ${'$'}env:DEPLOY_TOKEN", substring = true, useUnmergedTree = true).assertExists()
        approveButton().performScrollTo().performClick()
        rule.waitUntil(5_000) { server.approved.size == 1 }
        assertTrue(server.approved.single().startsWith("pickle.pc.v1.approve-secrets\n"))
    }

    @Test
    fun 방향을_바꾸는_글자와_모르는_칸을_보이고_서명한다() {
        card("""{"command":"type a\u202Etxt.exe","extra":{"b":1}}""")
        rule.onNodeWithText("type a[U+202E]txt.exe", useUnmergedTree = true).assertExists()
        rule.onNodeWithText("extra").assertExists()
        rule.onNodeWithText("{\"b\":1}", useUnmergedTree = true).assertExists()
        save("pccard-04-marks")
        approveButton().assertIsEnabled()
    }

    @Test
    fun 이_폰이_모르는_PC_는_거절만_할_수_있다() {
        card("""{"command":"ls"}""", pcId = "pc-other")
        rule.onNodeWithText("PC 에서 실행할까요?").assertExists()
        approveButton().assertDoesNotExist()
        save("pccard-05-unknown")
        rule.onNodeWithText("하지 않기").performScrollTo().performClick()
        assertEquals(listOf("req-1" to "deny"), answered)
    }

    @Test
    fun 끝난_카드는_결과만_남고_버튼이_없다() {
        show(
            "permission-card@2",
            """{"requestId":"req-1","status":"answered","resultText":"실행하지 않았어요","result":"no",
                "pc":{"pcId":"pc-1","taskId":"task-1","seq":3,"tool":"pc_delete","input":{"path":"메모.txt"},"folder":"f","reasons":["delete"],"nonce":"n","expiresAt":1}}""",
            "permission-card",
        )
        rule.onNodeWithText("「거실」의 파일을 지울까요?").assertExists()
        rule.onNodeWithText("실행하지 않았어요").assertExists()
        rule.onNodeWithText("하지 않기").assertDoesNotExist()
    }

    @Test
    fun 꺼진_PC_카드는_기다리는_카드이고_그만둘_수_있다() {
        show(
            "permission-card@2",
            """{"requestId":"req-1","status":"open","emoji":"💻","title":"「거실」 전원이 꺼져 있어요. 켜면 이어서 할게요","rows":[],"options":[{"id":"stop","label":"그만두기","myAnswer":"내 답: 그만두기"}]}""",
            "permission-card",
        )
        rule.onNodeWithText("허락이 필요해요").assertDoesNotExist()
        rule.onNodeWithText("내 허락이 필요해요").assertDoesNotExist()
        save("pccard-06-offline")
        rule.onNodeWithText("그만두기").performClick()
        assertEquals(listOf("req-1" to "stop"), answered)
    }

    @Test
    fun PC_에서_도는_작업은_멈출_수_있다() {
        show(
            "task-card@1",
            """{"title":"빌드 돌리기","status":"running","currentLabel":"「거실」에서 실행하는 중","startedAt":"$NOW","steps":[],"pc":{"name":"거실"}}""",
        )
        save("pccard-07-running")
        rule.onNodeWithText("멈추기").performClick()
        rule.waitUntil(5_000) { server.stopped == listOf("task-of-c1") }
    }

    @Test
    fun 파일을_내보내는_카드는_제목으로_읽기와_갈린다() {
        card("""{"path":"비밀.txt"}""", tool = "pc_send_file")
        rule.onNodeWithText("「거실」의 파일을 밖으로 꺼내 보관함에 보낼까요?").assertExists()
        approveButton().assertExists()
    }

    @Test
    fun 모르는_도구는_허락할_수_없다() {
        card("""{"path":"메모.txt"}""", tool = "pc_format")
        rule.onNodeWithText("앱을 업데이트해 주세요").assertExists()
        approveButton().assertDoesNotExist()
        rule.onNodeWithText("하지 않기").assertExists()
    }

    private val longAddress = "https://docs.example.com/projects/quarterly-planning/documents/meeting-notes-and-follow-up-actions/edit"

    private fun closeCard(targets: String? = """[{"tab":1,"title":"받은 편지함 (12) - 아주 긴 제목이라 여러 줄로 이어져도 끝까지 읽혀야 하는 메일","url":"https://mail.example.com/inbox"},{"tab":2,"title":"회의록\n\n가짜 줄","url":"$longAddress"},{"tab":3,"title":"","url":""}]""") = card(
        """{"tabs":[{"tab":1,"title":"모델이 쓴 제목"},{"tab":2},{"tab":3}]}""",
        tool = "browser_close_tabs", reasons = "\"close_tabs\"", folder = "", pcMore = targets?.let { ""","targets":$it""" }.orEmpty(),
    )

    private fun walkTabs(suffix: String) {
        closeCard()
        rule.onNodeWithText("「거실」의 탭을 닫을까요?").assertExists()
        rule.onNodeWithText("모델이 쓴 제목", substring = true, useUnmergedTree = true).assertDoesNotExist()
        rule.onNodeWithText("작업 폴더").assertDoesNotExist()
        rule.onNodeWithText("회의록 가짜 줄").assertExists()
        rule.onNodeWithText("(제목 없음)").assertExists()
        save("pccard-08-tabs-top$suffix")
        rule.onNodeWithText(longAddress).performScrollTo().assertIsDisplayed()
        save("pccard-09-tabs-address$suffix")
        rule.onNodeWithText("하지 않기").performScrollTo()
        rule.onNodeWithText("적던 글이 사라질 수 있어요").assertExists()
        save("pccard-10-tabs-bottom$suffix")
    }

    @Test
    fun 탭_닫기_카드는_PC_가_본_제목과_주소를_그대로_서명한다() {
        walkTabs("")
        approveButton().assertIsEnabled().performClick()
        rule.waitUntil(5_000) { server.approved.size == 1 }
        val signed = server.approved.single()
        assertTrue(signed.startsWith("pickle.pc.v1.approve-tabs\n"))
        assertTrue(signed.contains("""[2,"회의록\n\n가짜 줄","$longAddress"]"""))
    }

    @Test
    @Config(qualifiers = "+w320dp-h640dp-night-xhdpi", fontScale = 2f)
    fun 탭_카드는_어두운_큰_글씨_좁은_화면에서도_다_읽힌다() = walkTabs("-large-dark")

    @Test
    fun 탭_대상이_없거나_꼴이_다르면_허락할_수_없다() {
        closeCard(targets = null)
        approveButton().assertDoesNotExist()
        rule.onNodeWithText("하지 않기").assertExists()
    }
}

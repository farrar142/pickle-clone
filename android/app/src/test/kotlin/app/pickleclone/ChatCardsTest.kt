package app.pickleclone

import app.pickleclone.protocol.ViewerState
import org.robolectric.annotation.GraphicsMode
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.getValue
import app.pickleclone.designsystem.PickleHeader
import androidx.compose.ui.unit.dp
import androidx.compose.ui.Modifier
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.Box
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.Bundle
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.protocol.CardSnapshot
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.ConnectionState
import app.pickleclone.ui.ArchiveActions
import app.pickleclone.ui.CardsUi
import app.pickleclone.ui.ChatHomeScreen
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ChatCardsTest {
    @get:Rule
    val rule = createComposeRule()

    private val bundle = parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/task-card.bundle.json").readText())!!
    private val now = "2026-12-21T04:00:23.000Z"

    private var taskBundle = bundle
    private var moreBundles = emptyMap<String, Bundle>()

    private fun obj(s: String): JsonObject = Json.parseToJsonElement(s).jsonObject
    private fun cardItem() = ChatItem("m:m9", "m9", null, "pickle", "card", obj("""{"cardId":"c1","bundleRef":"task-card@1"}"""), 3)
    private fun show(items: List<ChatItem>, cards: Map<String, CardSnapshot> = emptyMap(), opened: MutableList<String> = mutableListOf()) {
        rule.setContent {
            PickleTheme {
                ChatHomeScreen(
                    pickleName = "피클",
                    state = ChatState(items = items, loaded = true, cards = cards, connection = ConnectionState.Online),
                    onSend = {},
                    onChoose = { _, _ -> },
                    onSignOut = {},
                    archiveActions = ArchiveActions(onOpen = { id, _ -> opened += id }),
                    cards = CardsUi(mapOf("task-card@1" to taskBundle) + moreBundles, now),
                )
            }
        }
    }

    private fun snap(state: String) = mapOf("c1" to CardSnapshot(Json.parseToJsonElement(state), 5))

    @Test
    fun 진행_중_카드는_단계와_안내를_보인다() {
        show(listOf(cardItem()), snap("""{"title":"데이트 코스 조사","status":"running","currentLabel":"웹 검색","startedAt":"2026-12-21T04:00:00.000Z","steps":[]}"""))
        rule.onNodeWithText("데이트 코스 조사").assertExists()
        rule.onNodeWithText("그동안 다른 얘기 하셔도 돼요").assertExists()
    }

    @Test
    fun 끝난_카드는_안내가_사라진다() {
        show(listOf(cardItem()), snap("""{"title":"데이트 코스 조사","status":"succeeded","startedAt":"2026-12-21T04:00:00.000Z","finishedAt":"2026-12-21T04:00:20.000Z","steps":[]}"""))
        rule.onNodeWithText("데이트 코스 조사").assertExists()
        rule.onNodeWithText("그동안 다른 얘기 하셔도 돼요").assertDoesNotExist()
    }

    @Test
    fun 카드_상태가_없으면_빈_말풍선도_없다() {
        show(listOf(cardItem(), ChatItem("m:x", "x", null, "pickle", "text", obj("""{"text":"안녕하세요"}"""), 4)))
        rule.onNodeWithText("안녕하세요").assertExists()
        rule.onNodeWithText("그동안 다른 얘기 하셔도 돼요").assertDoesNotExist()
    }

    @Test
    fun 모르는_종류의_말풍선은_그리지_않는다() {
        show(listOf(ChatItem("m:u", "u", null, "pickle", "future-kind", obj("""{"foo":1}"""), 4), ChatItem("m:x", "x", null, "pickle", "text", obj("""{"text":"끝"}"""), 5)))
        rule.onNodeWithText("끝").assertExists()
    }

    @Test
    fun 지운_파일_카드는_지운_파일로_보이고_열리지_않는다() {
        val opened = mutableListOf<String>()
        show(listOf(ChatItem("m:f", "f", null, "pickle", "file", obj("""{"artifactId":"a1","name":"데이트_코스.md","mime":"text/markdown","size":1536,"deleted":true}"""), 6)), opened = opened)
        rule.onNodeWithText("지운 파일").assertExists()
        rule.onNodeWithText("데이트_코스.md").performClick()
        assertEquals(emptyList<String>(), opened)
    }

    @Test
    fun 파일_카드는_MD와_크기를_보이고_누르면_시트를_연다() {
        val opened = mutableListOf<String>()
        show(listOf(ChatItem("m:f", "f", null, "pickle", "file", obj("""{"artifactId":"a1","name":"데이트_코스.md","mime":"text/markdown","size":1536}"""), 6)), opened = opened)
        rule.onNodeWithText("MD · 1.5 KB").assertExists()
        rule.onNodeWithText("데이트_코스.md").performClick()
        assertEquals(listOf("a1"), opened)
    }

    @Test
    fun 결정_카드가_떠_있으면_기다리는_작업은_한_줄로_준다() {
        val permission = ChatItem("m:m10", "m10", null, "pickle", "card", obj("""{"cardId":"p1","bundleRef":"permission-card@1"}"""), 4)
        taskBundle = parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/task-card-4.bundle.json").readText())!!
        show(
            listOf(cardItem(), permission),
            snap("""{"title":"장보기","status":"awaiting_permission","currentLabel":"허락을 기다리는 중","steps":[]}""") +
                ("p1" to CardSnapshot(Json.parseToJsonElement("""{"status":"open"}"""), 1)),
        )
        rule.onNodeWithText("장보기 · 허락을 기다리는 중").assertExists()
        rule.onNodeWithText("내 허락이 필요해요").assertExists()
    }

    @Test
    fun 답한_허락_카드가_아래에_있으면_작업_카드는_제목_없이_상태만_남는다() {
        val permission = ChatItem("m:m10", "m10", null, "pickle", "card", obj("""{"cardId":"p1","bundleRef":"permission-card@1"}"""), 4)
        taskBundle = parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/task-card-4.bundle.json").readText())!!
        show(
            listOf(cardItem(), permission),
            snap("""{"title":"🛒 머그컵 2개 주문","status":"awaiting_permission","currentLabel":"답을 받았어요","steps":[]}""") +
                ("p1" to CardSnapshot(Json.parseToJsonElement("""{"status":"answered","title":"머그컵 2개 주문"}"""), 1)),
        )
        rule.onNodeWithText("답을 받았어요").assertExists()
        rule.onNodeWithText("머그컵 2개 주문", substring = true).assertDoesNotExist()
    }

    @Test
    fun 끝난_금고_카드가_아래에_있으면_못_한_작업도_상태_한_줄만_남는다() {
        val vault = ChatItem("m:m10", "m10", null, "pickle", "card", obj("""{"cardId":"v1","bundleRef":"vault-card@1"}"""), 4)
        taskBundle = parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/task-card-4.bundle.json").readText())!!
        show(
            listOf(cardItem(), vault),
            snap("""{"title":"🛒 가짜 로그인","status":"succeeded","declined":true,"unable":true,"finishedAt":"2026-12-21T04:00:20.000Z","steps":[]}""") +
                ("v1" to CardSnapshot(Json.parseToJsonElement("""{"status":"closed","taskCardId":"c1"}"""), 1)),
        )
        rule.onNodeWithText("하지 못했어요", substring = true).assertExists()
        rule.onNodeWithText("가짜 로그인", substring = true).assertDoesNotExist()
    }

    @Test
    fun 직접_하기만_기다리면_배지가_직접_해_달라고_한다() {
        val takeover = ChatItem("m:m11", "m11", null, "pickle", "card", obj("""{"cardId":"t1","bundleRef":"takeover-card@1"}"""), 4)
        show(listOf(takeover), mapOf("t1" to CardSnapshot(Json.parseToJsonElement("""{"status":"open"}"""), 1)))
        rule.onNodeWithText("직접 해 주세요").assertExists()
        rule.onNodeWithText("내 허락이 필요해요").assertDoesNotExist()
    }

    @Test
    fun 입력_카드만_기다리면_배지가_입력이_필요하다고_한다() {
        val input = ChatItem("m:m10", "m10", null, "pickle", "card", obj("""{"cardId":"v1","bundleRef":"vault-card@1"}"""), 4)
        show(listOf(input), mapOf("v1" to CardSnapshot(Json.parseToJsonElement("""{"status":"open"}"""), 1)))
        rule.onNodeWithText("입력이 필요해요").assertExists()
        rule.onNodeWithText("내 허락이 필요해요").assertDoesNotExist()
    }

    @Test
    fun 허락_카드가_함께_있으면_배지는_허락이다() {
        val input = ChatItem("m:m10", "m10", null, "pickle", "card", obj("""{"cardId":"v1","bundleRef":"vault-card@1"}"""), 4)
        val permission = ChatItem("m:m11", "m11", null, "pickle", "card", obj("""{"cardId":"p1","bundleRef":"permission-card@1"}"""), 5)
        val open = CardSnapshot(Json.parseToJsonElement("""{"status":"open"}"""), 1)
        show(listOf(input, permission), mapOf("v1" to open, "p1" to open))
        rule.onNodeWithText("내 허락이 필요해요").assertExists()
    }

    private fun showConsent(status: String, consent: String) {
        moreBundles = mapOf("permission-card@1" to parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/permission-card.bundle.json").readText())!!)
        val item = ChatItem("m:m10", "m10", null, "pickle", "card", obj("""{"cardId":"p1","bundleRef":"permission-card@1"}"""), 4)
        val state =
            """{"requestId":"r1","status":"$status","title":"가짜 서버 MCP 권한 허락","options":[{"id":"allow","label":"허락"},{"id":"deny","label":"취소"}],"consent":$consent}"""
        show(listOf(item), mapOf("p1" to CardSnapshot(Json.parseToJsonElement(state), 1)))
        // 새로 나타난 카드의 단추는 0.7초 동안 누름을 받지 않는다(`CardHold`). 그 뒤를 본다.
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(800)
        rule.waitForIdle()
    }

    @Test
    fun 동의_허락_카드는_계정과_리소스와_권한과_풀이를_보인다() {
        showConsent("open", """{"account":"pickle@example.com","resource":"https://mcp.example.com/mcp","scopes":[{"name":"notes.read","text":"노트 읽기"},{"name":"notes.write"}]}""")
        rule.onNodeWithText("pickle@example.com 계정으로 로그인 완료").assertExists()
        rule.onNodeWithText("https://mcp.example.com/mcp").assertExists()
        rule.onNodeWithText("notes.read (노트 읽기)").assertExists()
        rule.onNodeWithText("notes.write").assertExists()
        rule.onNodeWithText("허락하면 발급된 토큰은", substring = true).assertExists()
        rule.onNodeWithText("허락").assertIsEnabled()
        rule.onNodeWithText("취소").assertIsEnabled()
    }

    @Test
    fun 누른_동의_허락_카드는_버튼이_흐려진_채_남고_모르는_계정은_줄이_없다() {
        showConsent("answered", """{"resource":"https://mcp.example.com/mcp","scopes":[{"name":"notes.read"}]}""")
        rule.onNodeWithText("계정으로 로그인 완료", substring = true).assertDoesNotExist()
        rule.onNodeWithText("허락").assertIsNotEnabled()
        rule.onNodeWithText("취소").assertIsNotEnabled()
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun 머리글의_이름과_상태는_길어도_한_줄이다() {
        var long by mutableStateOf(false)
        val name = { if (long) "아주 긴 이름을 가진 나의 피클 ".repeat(3) else "콩이" }
        val status = { if (long) "あなたの許可が必要です".repeat(3) else "許可" }
        rule.setContent { PickleTheme { Box(Modifier.width(200.dp)) { PickleHeader(name(), status = status(), ask = true) } } }
        fun heights() = listOf(name(), status()).map { rule.onNodeWithText(it).fetchSemanticsNode().size.height }
        val oneLine = heights()
        long = true
        rule.waitForIdle()
        assertEquals(oneLine, heights())
    }

    @Test
    fun 파일_카드는_형식_문자열_대신_종류_이름을_보인다() {
        show(listOf(ChatItem("m:f", "f", null, "pickle", "file", obj("""{"artifactId":"a1","name":"예산.xlsx","mime":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","size":9318}"""), 6)))
        rule.onNodeWithText("표 문서 · 9.1 KB").assertExists()
    }

    @Test
    fun 알림이_채팅을_열면_열어_둔_파일을_닫는다() {
        var closed = 0
        rule.setContent {
            PickleTheme {
                ChatHomeScreen("피클", ChatState(loaded = true), {}, { _, _ -> }, {}, viewer = ViewerState.Failed("a1", notFound = true, name = "예산.md"), archiveActions = ArchiveActions(onCloseViewer = { closed++ }), chatRequests = 1)
            }
        }
        rule.waitForIdle()
        assertEquals(1, closed)
    }
}

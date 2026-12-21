package kr.co.sandcorp.pickle

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.interpreter.parseBundle
import kr.co.sandcorp.pickle.protocol.CardSnapshot
import kr.co.sandcorp.pickle.protocol.ChatItem
import kr.co.sandcorp.pickle.protocol.ChatState
import kr.co.sandcorp.pickle.ui.ArchiveActions
import kr.co.sandcorp.pickle.ui.CardsUi
import kr.co.sandcorp.pickle.ui.ChatHomeScreen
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

    private fun obj(s: String): JsonObject = Json.parseToJsonElement(s).jsonObject
    private fun cardItem() = ChatItem("m:m9", "m9", null, "pickle", "card", obj("""{"cardId":"c1","bundleRef":"task-card@1"}"""), 3)
    private fun show(items: List<ChatItem>, cards: Map<String, CardSnapshot> = emptyMap(), opened: MutableList<String> = mutableListOf()) {
        rule.setContent {
            PickleTheme {
                ChatHomeScreen(
                    pickleName = "피클",
                    state = ChatState(items = items, loaded = true, cards = cards),
                    onSend = {},
                    onChoose = { _, _ -> },
                    onSignOut = {},
                    archiveActions = ArchiveActions(onOpen = { id, _ -> opened += id }),
                    cards = CardsUi(mapOf("task-card@1" to bundle), now),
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
    fun 파일_카드는_MD와_크기를_보이고_누르면_시트를_연다() {
        val opened = mutableListOf<String>()
        show(listOf(ChatItem("m:f", "f", null, "pickle", "file", obj("""{"artifactId":"a1","name":"데이트_코스.md","mime":"text/markdown","size":1536}"""), 6)), opened = opened)
        rule.onNodeWithText("MD · 1.5 KB").assertExists()
        rule.onNodeWithText("데이트_코스.md").performClick()
        assertEquals(listOf("a1"), opened)
    }

    @Test
    fun 기록에서_불러온_끝난_카드만으로는_알림_권한을_묻지_않고_일을_맡긴_뒤에_묻는다() {
        val done = mapOf("c1" to kr.co.sandcorp.pickle.protocol.CardSnapshot(kotlinx.serialization.json.Json.parseToJsonElement("""{"status":"succeeded","steps":[]}"""), 1))
        assertEquals(false, kr.co.sandcorp.pickle.ui.shouldAskNotificationPermission(false, done))
        assertEquals(true, kr.co.sandcorp.pickle.ui.shouldAskNotificationPermission(true, done))
        assertEquals(false, kr.co.sandcorp.pickle.ui.shouldAskNotificationPermission(true, emptyMap()))
    }

    @Test
    fun 알림_권한은_진행이_움직인_뒤_진행_중에_묻고_완료_요약은_가리지_않는다() {
        fun card(json: String) = mapOf("c1" to kr.co.sandcorp.pickle.protocol.CardSnapshot(kotlinx.serialization.json.Json.parseToJsonElement(json), 1))
        assertEquals(false, kr.co.sandcorp.pickle.ui.cardShownProgress(emptyMap()))
        assertEquals(false, kr.co.sandcorp.pickle.ui.cardShownProgress(card("""{"status":"queued","steps":[]}""")))
        assertEquals(false, kr.co.sandcorp.pickle.ui.cardShownProgress(card("""{"status":"running","steps":[]}""")))
        assertEquals(false, kr.co.sandcorp.pickle.ui.cardShownProgress(card("""{"status":"running","steps":[{"label":"찾는 중"}]}""")))
        assertEquals(true, kr.co.sandcorp.pickle.ui.cardShownProgress(card("""{"status":"running","steps":[{"label":"찾는 중"},{"label":"읽는 중"}]}""")))
        assertEquals(true, kr.co.sandcorp.pickle.ui.cardShownProgress(card("""{"status":"succeeded","steps":[{"label":"찾는 중"}]}""")))
        assertEquals(true, kr.co.sandcorp.pickle.ui.cardShownProgress(card("""{"status":"failed","steps":[]}""")))
    }
}

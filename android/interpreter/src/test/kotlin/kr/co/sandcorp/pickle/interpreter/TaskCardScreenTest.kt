package kr.co.sandcorp.pickle.interpreter

import org.robolectric.annotation.GraphicsMode
import org.junit.Assert.assertTrue
import androidx.compose.ui.unit.height
import androidx.compose.ui.unit.width
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.foundation.layout.width
import androidx.compose.ui.unit.dp
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@GraphicsMode(GraphicsMode.Mode.NATIVE)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TaskCardScreenTest {
    @get:Rule
    val rule = createComposeRule()

    private val taskCard = parseBundle(Fixtures.text("bundles/task-card.bundle.json"))!!
    private val now = "2026-12-21T04:00:23.000Z"

    private fun show(bundle: Bundle, state: Map<String, Value>, onAction: (BundleAction) -> Unit = {}) {
        rule.setContent { BundleView(bundle, Value.Obj(state), now, onAction) }
    }

    private fun s(v: String) = Value.Str(v)

    @Test
    fun 준비하는_중() {
        show(taskCard, mapOf("title" to s("데이트 코스 조사"), "status" to s("queued")))
        rule.onNodeWithText("데이트 코스 조사").assertExists()
        rule.onNodeWithText("준비하는 중").assertExists()
        rule.onNodeWithText("그동안 다른 얘기 하셔도 돼요").assertDoesNotExist()
    }

    @Test
    fun 진행_중에는_단계와_경과를_보인다() {
        show(
            taskCard,
            mapOf(
                "title" to s("데이트 코스 조사"),
                "status" to s("running"),
                "currentLabel" to s("검색: 서울 데이트 코스"),
                "startedAt" to s("2026-12-21T04:00:00Z"),
            ),
        )
        rule.onNodeWithText("검색: 서울 데이트 코스").assertExists()
        rule.onNodeWithText("· 0:23").assertExists()
        rule.onNodeWithText("그동안 다른 얘기 하셔도 돼요").assertExists()
        rule.onNodeWithText("준비하는 중").assertDoesNotExist()
    }

    @Test
    fun 단계_줄과_경과_시간_사이는_띄운다() {
        show(taskCard, mapOf("title" to s("t"), "status" to s("running"), "currentLabel" to s("페이지를 읽었어요"), "startedAt" to s("2026-12-21T04:00:00Z")))
        val label = rule.onNodeWithText("페이지를 읽었어요").fetchSemanticsNode().boundsInRoot
        val elapsed = rule.onNodeWithText("· 0:23").fetchSemanticsNode().boundsInRoot
        val gap = with(rule.density) { (elapsed.left - label.right).toDp() }
        assert(gap >= 4.dp) { "간격 $gap" }
    }

    @Test
    fun 단계_줄이_길어도_경과_시간은_한_줄로_제_폭을_갖는다() {
        // Robolectric 글꼴은 글자당 1px 안팎이라 폭을 넘기려면 아주 길어야 한다.
        var label by mutableStateOf("검색을 했어요")
        rule.setContent {
            val state = Value.Obj(mapOf("title" to s("t"), "status" to s("running"), "currentLabel" to s(label), "startedAt" to s("2026-12-21T04:00:00Z")))
            androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.width(300.dp)) { BundleView(taskCard, state, now, {}) }
        }
        fun elapsedSize(): Pair<Int, Int> = rule.onNodeWithText("· 0:23").fetchSemanticsNode().size.let { it.width to it.height }
        val short = elapsedSize()
        label = "“국경일 공휴일 유래 삼일절 제헌절 광복절 개천절 한글날 의미” 검색을 했어요 그리고 또 한참 더 긴 단계 줄 ".repeat(30)
        rule.waitForIdle()
        assertEquals(short, elapsedSize())
    }

    @Test
    fun 완료와_실패() {
        show(taskCard, mapOf("title" to s("t"), "status" to s("succeeded"), "finishedAt" to s("2026-12-21T04:00:00Z")))
        rule.onNodeWithText("완료 · 방금").assertExists()
        rule.onNodeWithText("실패").assertDoesNotExist()
    }

    @Test
    fun 실패() {
        show(taskCard, mapOf("title" to s("t"), "status" to s("failed"), "finishedAt" to s("2026-12-21T04:00:00Z")))
        rule.onNodeWithText("실패 · 방금").assertExists()
    }

    @Test
    fun 오류_노드와_모르는_type_은_숨기고_나머지를_그린다() {
        val bundle = parseBundle(
            """{"schema":1,"name":"t","version":1,"root":{"type":"Column","children":[
              {"type":"Hologram","text":"숨김1"},
              {"type":"Text","text":"숨김2","visible":"state.a =="},
              {"type":"Text","text":"{{ state.list }}"},
              {"type":"Text","text":"남음"}]}}""",
        )!!
        show(bundle, mapOf("list" to Value.Arr(listOf(Value.Num(1.0)))))
        rule.onNodeWithText("남음").assertExists()
        rule.onNodeWithText("숨김1").assertDoesNotExist()
        rule.onNodeWithText("숨김2").assertDoesNotExist()
    }

    @Test
    fun 파일_카드를_누르면_openArtifact() {
        val bundle = parseBundle(
            """{"schema":1,"name":"t","version":1,"root":{"type":"FileCard","name":"{{ state.name }}","mime":"text/markdown","size":1536,
              "onTap":{"action":"openArtifact","artifactId":"{{ state.id }}"}}}""",
        )!!
        val got = mutableListOf<BundleAction>()
        show(bundle, mapOf("name" to s("결과.md"), "id" to s("a1")), got::add)
        rule.onNodeWithText("결과.md").performClick()
        assertEquals(listOf<BundleAction>(BundleAction.OpenArtifact("a1")), got)
        rule.onNodeWithText("text/markdown · 1.5 KB").assertExists()
    }

    @Test
    fun 파일_카드_크기가_음수나_무한대여도_죽지_않는다() {
        val bundle = parseBundle(
            """{"schema":1,"name":"t","version":1,"root":{"type":"Column","children":[
              {"type":"FileCard","name":"음수.md","mime":"text/markdown","size":-1},
              {"type":"FileCard","name":"무한.md","mime":"text/markdown","size":1e400}]}}""",
        )!!
        show(bundle, emptyMap())
        rule.onNodeWithText("음수.md").assertExists()
        rule.onNodeWithText("무한.md").assertExists()
    }

    private val permissionCard = parseBundle(Fixtures.text("bundles/permission-card.bundle.json"))!!

    private fun permission(status: String, vararg labels: String) = mapOf(
        "requestId" to s("r1"),
        "emoji" to s("🛒"),
        "title" to s("쿠키 세트 주문"),
        "rows" to Value.Arr(listOf(Value.Obj(mapOf("label" to s("수량"), "value" to s("2개"))))),
        "options" to Value.Arr(labels.mapIndexed { i, l -> Value.Obj(mapOf("id" to s("o${i + 1}"), "label" to s(l))) }),
        "status" to s(status),
        "answerText" to if (status == "answered") s(labels.first()) else Value.Null,
    )

    @Test
    fun 열린_허락_카드는_버튼을_누르면_요청과_선택지를_알린다() {
        val got = mutableListOf<BundleAction>()
        show(permissionCard, permission("open", "네", "아니요")) { got += it }
        rule.onNodeWithText("수량").assertExists()
        rule.onNodeWithText("아니요").performClick()
        assertEquals(listOf<BundleAction>(BundleAction.AnswerPermission("r1", "o2")), got)
    }

    @Test
    fun 값이_길어도_라벨은_제자리에_온전히_보인다() {
        val long = "시험용 가게에서 고른 쿠키 세트 두 개를 문 앞에 두고 벨은 누르지 말아 달라고 적기 ".repeat(2)
        val state = permission("open", "네", "아니요") + mapOf("rows" to Value.Arr(listOf(Value.Obj(mapOf("label" to s("참고"), "value" to s(long))))))
        show(permissionCard, state)
        val label = rule.onNodeWithText("참고").getUnclippedBoundsInRoot()
        val value = rule.onNodeWithText(long).getUnclippedBoundsInRoot()
        assertTrue("라벨이 한 글자 폭으로 쪼개지지 않는다", label.width > label.height)
        assertTrue("값은 라벨 오른쪽", value.left >= label.right)
    }

    @Test
    fun 선택지가_셋이면_버튼도_셋() {
        show(permissionCard, permission("open", "하나", "둘", "셋"))
        for (label in listOf("하나", "둘", "셋")) rule.onNodeWithText(label).assertExists()
    }

    @Test
    fun 답한_카드는_고른_답을_보이고_버튼이_없다() {
        show(permissionCard, permission("answered", "네", "아니요"))
        rule.onNodeWithText("✔ 네").assertExists()
        rule.onNodeWithText("네").assertDoesNotExist()
        rule.onNodeWithText("아니요").assertDoesNotExist()
    }

    @Test
    fun 막힌_버튼은_눌러도_알리지_않는다() {
        val got = mutableListOf<BundleAction>()
        rule.setContent { BundleView(permissionCard, Value.Obj(permission("open", "네")), now, { got += it }, blocked = { true }) }
        rule.onNodeWithText("네").assertIsNotEnabled().performClick()
        assertEquals(emptyList<BundleAction>(), got)
    }

    @Test
    fun 허락_대기_작업_카드() {
        val bundle = parseBundle(Fixtures.text("bundles/task-card-2.bundle.json"))!!
        show(bundle, mapOf("title" to s("쿠키 주문"), "status" to s("awaiting_permission"), "currentLabel" to s("허락을 기다리는 중")))
        rule.onNodeWithText("쿠키 주문").assertExists()
        rule.onNodeWithText("허락을 기다리는 중").assertExists()
    }
}

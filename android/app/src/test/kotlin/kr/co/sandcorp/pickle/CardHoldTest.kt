package kr.co.sandcorp.pickle

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.interpreter.parseBundle
import kr.co.sandcorp.pickle.protocol.CardSnapshot
import kr.co.sandcorp.pickle.protocol.ChatItem
import kr.co.sandcorp.pickle.protocol.ChatState
import kr.co.sandcorp.pickle.ui.CardsUi
import kr.co.sandcorp.pickle.ui.ChatHomeScreen
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

/** 막 나타나거나 저절로 옮겨진 카드의 단추(#333). 시계는 시험이 당긴다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class CardHoldTest {
    @get:Rule
    val rule = createComposeRule()

    private val bundles = mapOf(
        "permission-card@1" to parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/permission-card.bundle.json").readText())!!,
    )
    private val answers = mutableListOf<String>()
    private var state by mutableStateOf(ChatState(loaded = true))

    private fun obj(s: String): JsonObject = Json.parseToJsonElement(s).jsonObject
    private fun text(i: Int) = ChatItem("m:t$i", "t$i", null, "pickle", "text", obj("""{"text":"말 $i"}"""), i.toLong())
    private fun card(id: String) = ChatItem("m:$id", id, null, "pickle", "card", obj("""{"cardId":"$id","bundleRef":"permission-card@1"}"""), 100)
    private fun snap(id: String, button: String) = id to CardSnapshot(
        obj("""{"requestId":"$id","emoji":"🔐","title":"$id","rows":[],"status":"open","options":[{"id":"ok","label":"$button"}]}"""),
        1,
    )

    private fun show() {
        state = ChatState(items = (1..30).map(::text) + card("pay"), loaded = true, cards = mapOf(snap("pay", "결제하기")))
        rule.setContent {
            PickleTheme {
                Box(Modifier.height(500.dp)) {
                    ChatHomeScreen("피클", state, {}, { _, _ -> }, {}, cards = CardsUi(bundles, onAnswerPermission = { id, _ -> answers += id }))
                }
            }
        }
        settle()
    }

    /** 배치를 마치고 0.7초를 넘긴다. */
    private fun settle() {
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(800)
        rule.waitForIdle()
    }

    /** 멈춘 시계에서 바뀐 상태를 배치까지 옮긴다. 0.7초에는 못 미친다. */
    private fun frames() = repeat(3) {
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(50)
    }

    private fun button(label: String) = rule.onNodeWithText(label)
    private fun center(label: String): Offset = button(label).fetchSemanticsNode().boundsInRoot.center

    @Test
    fun 새_카드에_밀린_옛_자리의_누름은_새_카드의_답이_되지_않는다() {
        show()
        val old = center("결제하기")
        rule.mainClock.autoAdvance = false
        state = state.copy(items = state.items + card("order"), cards = state.cards + snap("order", "주문하기"))
        frames()

        rule.onRoot().performTouchInput { click(old) }
        button("주문하기").assertIsNotEnabled().performClick()
        // 옮겨진 카드도 같다.
        button("결제하기").assertIsNotEnabled()
        assertEquals(emptyList<String>(), answers)

        rule.mainClock.advanceTimeBy(800)
        button("주문하기").assertIsEnabled().performClick()
        assertEquals(listOf("order"), answers)
    }

    @Test
    fun 사용자가_직접_스크롤한_뒤에는_바로_눌린다() {
        show()
        rule.mainClock.autoAdvance = false
        state = state.copy(items = state.items + text(31))
        frames()
        button("결제하기").assertIsNotEnabled()

        rule.onRoot().performTouchInput { swipeDown(startY = height * 0.4f, endY = height * 0.45f, durationMillis = 100) }
        frames()
        button("결제하기").assertIsEnabled().performClick()
        assertEquals(listOf("pay"), answers)
    }
}

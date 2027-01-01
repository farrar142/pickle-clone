package app.pickleclone

import app.pickleclone.ui.LocalNotifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.runtime.Composable
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.Lifecycle
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.foundation.layout.height
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import android.app.Application
import android.app.NotificationManager
import androidx.test.core.app.ApplicationProvider
import app.pickleclone.push.AppForeground
import app.pickleclone.push.PushNotifier
import org.robolectric.Shadows.shadowOf
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.ConnectionState
import app.pickleclone.protocol.OlderHistory
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.performTextReplacement
import app.pickleclone.ui.CardsUi
import app.pickleclone.ui.SendRejections
import app.pickleclone.protocol.ChatMemory
import app.pickleclone.protocol.RECEIPT_DELIVERED
import app.pickleclone.protocol.RECEIPT_READ
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.interpreter.parseBundle
import java.io.File

@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ChatScreenTest {
    @get:Rule
    val rule = createComposeRule()

    private fun text(id: String, role: String, body: String, pending: Boolean = false) =
        ChatItem("m:$id", id, null, role, "text", JsonObject(mapOf("text" to JsonPrimitive(body))), null, pending)

    private fun choice(id: String, selected: String? = null): ChatItem {
        val opts = JsonArray(
            listOf("a" to "항상 물어봐요", "b" to "되돌릴 수 없는 일만 물어봐요", "c" to "필요할 때만 물어봐요").map { (i, t) ->
                JsonObject(mapOf("id" to JsonPrimitive(i), "title" to JsonPrimitive(t), "description" to JsonPrimitive("설명 $i")))
            },
        )
        val body = buildMap<String, kotlinx.serialization.json.JsonElement> {
            put("text", JsonPrimitive("어디까지 맡길까요?"))
            put("options", opts)
            if (selected != null) put("selected", JsonPrimitive(selected))
        }
        return ChatItem("m:$id", id, null, "pickle", "choice", JsonObject(body), 1)
    }

    private fun show(
        state: ChatState,
        sent: MutableList<String> = mutableListOf(),
        chosen: MutableList<Pair<String, String>> = mutableListOf(),
    ) = rule.setContent {
        WithNotifier { PickleTheme { ChatHomeScreen("삐뺘", state, { sent += it }, { m, c -> chosen += m to c }, {}) } }
    }

    /** 앱의 루트처럼 푸시 알림을 거두는 쪽을 잇는다. */
    @Composable
    private fun WithNotifier(content: @Composable () -> Unit) =
        CompositionLocalProvider(LocalNotifier provides PushNotifier(LocalContext.current), content = content)

    @Test
    fun 채팅에_결과가_보인_작업의_알림은_거두고_나머지는_남긴다() {
        val context = ApplicationProvider.getApplicationContext<Application>()
        val nm = context.getSystemService(NotificationManager::class.java)
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        AppForeground.reset()
        for ((task, card) in listOf("t1" to "c1", "t2" to "c2")) {
            PushNotifier(context).handle(mapOf("type" to "task_done", "taskId" to task, "cardId" to card, "status" to "failed"))
        }
        val failed = ChatItem("m:1", "1", null, "pickle", "text", JsonObject(mapOf("text" to JsonPrimitive("열지 못했어요"), "taskCardId" to JsonPrimitive("c1"))), 1)
        show(ChatState(items = listOf(failed), connection = ConnectionState.Online, loaded = true))
        rule.waitForIdle()
        assertEquals(listOf("t2"), nm.activeNotifications.map { it.tag })
    }

    @Test
    fun 결과가_늦게_보이면_그때_그_작업의_알림을_거둔다() {
        val context = ApplicationProvider.getApplicationContext<Application>()
        val nm = context.getSystemService(NotificationManager::class.java)
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        AppForeground.reset()
        PushNotifier(context).handle(mapOf("type" to "task_done", "taskId" to "t1", "cardId" to "c1", "status" to "succeeded"))
        var state by mutableStateOf(ChatState(connection = ConnectionState.Online, loaded = true))
        rule.setContent { WithNotifier { PickleTheme { ChatHomeScreen("삐뺘", state, {}, { _, _ -> }, {}) } } }
        rule.waitForIdle()
        assertEquals(listOf("t1"), nm.activeNotifications.map { it.tag })
        val result = ChatItem("m:1", "1", null, "pickle", "text", JsonObject(mapOf("text" to JsonPrimitive("조사 끝"), "taskCardId" to JsonPrimitive("c1"))), 1)
        state = state.copy(items = listOf(result))
        rule.waitForIdle()
        assertEquals(emptyList<String>(), nm.activeNotifications.map { it.tag })
    }

    @Test
    fun 채팅에_결과_말풍선이_보인_연습_전화의_알림은_거둔다() {
        val context = ApplicationProvider.getApplicationContext<Application>()
        val nm = context.getSystemService(NotificationManager::class.java)
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        AppForeground.reset()
        for (id in listOf("p1", "p2")) PushNotifier(context).handle(phonePush(id))
        show(ChatState(items = listOf(phoneResult("p1")), connection = ConnectionState.Online, loaded = true))
        rule.mainClock.advanceTimeBy(5_000)
        rule.waitForIdle()
        assertEquals(listOf("p2"), nm.activeNotifications.map { it.tag })
        AppForeground.reset()
    }

    @Test
    fun 홈으로_나가는_사이에_그려진_결과_말풍선은_본_것이_아니다() {
        val context = ApplicationProvider.getApplicationContext<Application>()
        val nm = context.getSystemService(NotificationManager::class.java)
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        AppForeground.reset()
        val owner = object : LifecycleOwner {
            val registry = LifecycleRegistry.createUnsafe(this)
            override val lifecycle: Lifecycle get() = registry
        }
        owner.registry.currentState = Lifecycle.State.RESUMED
        val state = ChatState(items = listOf(phoneResult("p1")), connection = ConnectionState.Online, loaded = true)
        rule.setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides owner, LocalNotifier provides PushNotifier(LocalContext.current)) {
                PickleTheme { ChatHomeScreen("삐뺘", state, {}, { _, _ -> }, {}) }
            }
        }
        rule.mainClock.advanceTimeBy(500)
        rule.runOnIdle { owner.registry.currentState = Lifecycle.State.CREATED }
        rule.mainClock.advanceTimeBy(5_000)
        rule.waitForIdle()
        PushNotifier(context).handle(phonePush("p1"))
        assertEquals(listOf("p1"), nm.activeNotifications.map { it.tag })
        AppForeground.reset()
    }

    private fun phonePush(id: String) = mapOf("type" to "phone", "phoneCallId" to id, "title" to "연습 전화")

    private fun phoneResult(call: String, body: String = "통화 종료", seq: Long = 1) =
        ChatItem("m:$seq", "$seq", null, "pickle", "text", JsonObject(mapOf("text" to JsonPrimitive(body), "fromCall" to JsonPrimitive(call))), seq)

    @Test
    fun 헤더에_피클_이름과_상태_줄() {
        show(ChatState(status = "생각 중...", connection = ConnectionState.Online, loaded = true))
        rule.onNodeWithText("삐뺘").assertExists()
        rule.onNodeWithText("생각 중...").assertExists()
    }

    @Test
    fun 상태가_바뀌면_줄이_바뀌고_없으면_사라진다() {
        var state by mutableStateOf(ChatState(status = "생각 중...", connection = ConnectionState.Online, loaded = true))
        rule.setContent { PickleTheme { ChatHomeScreen("삐뺘", state, {}, { _, _ -> }, {}) } }
        rule.onNodeWithText("생각 중...").assertExists()
        state = state.copy(status = "입력 중…")
        rule.onNodeWithText("입력 중…").assertExists()
        state = state.copy(status = null)
        rule.onAllNodes(hasText("입력 중…")).assertCountEquals(0)
    }

    @Test
    fun 말풍선과_3택_카드가_보이고_고르면_알린다() {
        val chosen = mutableListOf<Pair<String, String>>()
        show(ChatState(items = listOf(text("t1", "pickle", "안녕하세요"), choice("ch1")), connection = ConnectionState.Online, loaded = true), chosen = chosen)
        // 목록은 바닥(3택 카드)에 붙어 있어 첫 말풍선은 올려야 보인다.
        rule.onNode(hasScrollToNodeAction()).performScrollToNode(hasText("안녕하세요"))
        rule.onNodeWithText("안녕하세요").assertExists()
        rule.onAllNodesWithText("어디까지 맡길까요?").assertCountEquals(1)
        rule.onNodeWithText("3. 필요할 때만 물어봐요", substring = true).performScrollTo().performClick()
        assertEquals(listOf("ch1" to "c"), chosen)
    }

    @Test
    fun 이미_고른_카드는_다시_알리지_않는다() {
        val chosen = mutableListOf<Pair<String, String>>()
        show(ChatState(items = listOf(choice("ch1", selected = "b")), connection = ConnectionState.Online, loaded = true), chosen = chosen)
        rule.onNodeWithText("항상 물어봐요", substring = true).performClick()
        assertEquals(emptyList<Pair<String, String>>(), chosen)
    }

    @Test
    fun 상태는_내_마지막_말에만_붙고_확인_필요는_눌러_다시_보낸다() {
        val retried = mutableListOf<String>()
        fun mine(id: String, body: String, unconfirmed: Boolean = false) =
            ChatItem("m:$id", id, id, "user", "text", JsonObject(mapOf("text" to JsonPrimitive(body))), null, unconfirmed = unconfirmed)
        var state by mutableStateOf(ChatState(items = listOf(mine("1", "앞"), mine("2", "뒤")), receipts = mapOf("1" to RECEIPT_READ, "2" to RECEIPT_DELIVERED), connection = ConnectionState.Online, loaded = true))
        rule.setContent { WithNotifier { PickleTheme { ChatHomeScreen("삐뺘", state, {}, { _, _ -> }, {}, { retried += it }) } } }
        rule.onNodeWithText("전달됨").assertExists()
        rule.onNodeWithText("읽음").assertDoesNotExist()
        state = state.copy(items = listOf(mine("3", "모름", unconfirmed = true)))
        rule.onNodeWithText("확인 필요", substring = true).performClick()
        assertEquals(listOf("3"), retried)
    }

    @Test
    fun 거절된_말은_빈_입력창에_되돌리고_안내한다() {
        val returned = mutableListOf<String>()
        val failed = ChatItem("c:1", null, "c1", "user", "text", JsonObject(mapOf("text" to JsonPrimitive("거절된 글"))), null, failed = true)
        rule.setContent {
            WithNotifier { PickleTheme { ChatHomeScreen("삐뺘", ChatState(items = listOf(failed), rejected = "c1", connection = ConnectionState.Online, loaded = true), {}, { _, _ -> }, {}, rejections = SendRejections(onReturned = { returned += it })) } }
        }
        rule.onNodeWithText("메시지를 보내지 못했어요. 글은 입력창에 있어요.").assertExists()
        rule.onNode(hasSetTextAction()).assertTextContains("거절된 글")
        assertEquals(listOf("c1"), returned)
    }

    private class Memory(var kept: String = "", var read: Long = 0) : ChatMemory {
        override fun draft() = kept

        override fun saveDraft(text: String) {
            kept = text
        }

        override fun readSeq() = read

        override fun saveReadSeq(seq: Long) {
            read = seq
        }
    }

    @Test
    fun 쓰던_글은_다시_켜도_남고_안_읽은_말_앞에_구분선을_긋는다() {
        val memory = Memory(kept = "쓰다 만 글", read = 1)
        val items = listOf(
            ChatItem("m:1", "1", null, "pickle", "text", JsonObject(mapOf("text" to JsonPrimitive("본 말"))), 1),
            ChatItem("m:2", "2", null, "pickle", "text", JsonObject(mapOf("text" to JsonPrimitive("새 말"))), 2),
        )
        rule.setContent { WithNotifier { PickleTheme { ChatHomeScreen("삐뺘", ChatState(items = items, connection = ConnectionState.Online, loaded = true), {}, { _, _ -> }, {}, memory = memory) } } }
        rule.onNode(hasSetTextAction()).assertTextContains("쓰다 만 글")
        rule.onNodeWithText("여기부터 읽지 않음").assertExists()
        rule.onNode(hasSetTextAction()).performTextReplacement("고친 글")
        rule.waitForIdle()
        assertEquals("고친 글", memory.kept)
        assertEquals(2L, memory.read)
    }

    @Test
    fun 빈_채팅의_추천은_누르면_보내고_끊긴_답은_이어서_답하게_한다() {
        val sent = mutableListOf<String>()
        var state by mutableStateOf(ChatState(connection = ConnectionState.Online, loaded = true))
        rule.setContent { WithNotifier { PickleTheme { ChatHomeScreen("삐뺘", state, { sent += it }, { _, _ -> }, {}) } } }
        rule.onNodeWithText("오늘 저녁 메뉴를 추천해 줘").performClick()
        state = state.copy(items = listOf(ChatItem("m:1", "1", null, "pickle", "text", JsonObject(mapOf("text" to JsonPrimitive("문제가 생겼어요"), "interrupted" to JsonPrimitive(true))), 1)))
        rule.onNodeWithText("답변이 중단됐어요").assertExists()
        rule.onNodeWithText("이어서 답하기").performClick()
        assertEquals(listOf("오늘 저녁 메뉴를 추천해 줘", "이어서 답해 줘"), sent)
    }

    @Test
    fun 못_보낸_말풍선은_표시되고_누르면_다시_보낸다() {
        val retried = mutableListOf<String>()
        val pending = ChatItem("c:1", null, "c1", "user", "text", JsonObject(mapOf("text" to JsonPrimitive("대기 글"))), null, pending = true)
        val failed = ChatItem("c:2", null, "c2", "user", "text", JsonObject(mapOf("text" to JsonPrimitive("실패 글"))), null, failed = true)
        rule.setContent {
            PickleTheme { ChatHomeScreen("삐뺘", ChatState(items = listOf(failed, pending), connection = ConnectionState.Online, loaded = true), {}, { _, _ -> }, {}, { retried += it }) }
        }
        rule.onNodeWithText("보내는 중").assertExists()
        rule.onNodeWithText("보내지 못했어요. 눌러서 다시 보내요").performClick()
        assertEquals(listOf("c2"), retried)
    }

    @Test
    fun 피클_말풍선의_마크다운은_기호_없이_그려진다() {
        show(ChatState(items = listOf(text("t1", "pickle", "**굵게** 와 `코드`")), connection = ConnectionState.Online, loaded = true))
        rule.onNodeWithText("굵게 와 코드").assertExists()
        rule.onNodeWithContentDescription("굵게 와 코드").assertExists()
    }

    @Test
    fun 입력하고_보내면_글이_전달되고_입력칸이_비워진다() {
        val sent = mutableListOf<String>()
        show(ChatState(connection = ConnectionState.Online, loaded = true), sent = sent)
        rule.onNodeWithContentDescription("메시지를 입력하세요").performTextInput("안녕")
        rule.onNodeWithContentDescription("보내기").performClick()
        assertEquals(listOf("안녕"), sent)
        rule.onNodeWithText("메시지를 입력하세요").assertExists()
    }

    @Test
    fun 빈_입력은_보내지_않는다() {
        val sent = mutableListOf<String>()
        show(ChatState(connection = ConnectionState.Online, loaded = true), sent = sent)
        rule.onNodeWithContentDescription("보내기").performClick()
        assertEquals(emptyList<String>(), sent)
    }

    @Test
    fun 아래_탭_넷과_보관함_빈_화면() {
        show(ChatState(connection = ConnectionState.Online, loaded = true))
        listOf("채팅", "둘러보기", "보관함", "나의 피클").forEach { rule.onNodeWithContentDescription(it).assertExists() }
        rule.onNodeWithContentDescription("연락처").assertDoesNotExist()
        rule.tab("보관함")
        rule.onNodeWithText("문서").assertExists()
        rule.onNodeWithText("아직 생성한 문서가 없어요").assertExists()
        rule.onNodeWithText("미디어").performClick()
        rule.onNodeWithText("아직 생성한 미디어가 없어요").assertExists()
        // 빈 탭에도 탭 이름이 화면 제목으로 있다.
        rule.tab("둘러보기")
        rule.onNodeWithText("둘러보기").assertIsDisplayed()
        rule.onNodeWithText("당겨서 새로 고침").assertExists()
        rule.tab("나의 피클")
        rule.onNodeWithText("나의 피클").assertExists()
        rule.tab("연락처")
        rule.onNodeWithText("준비 중이에요").assertExists()
    }

    @Test
    fun 새_말이_오거나_화면이_줄어도_목록은_바닥에_붙는다() {
        val many = (1..30).map { text("t$it", if (it % 2 == 0) "user" else "pickle", "말 $it") }
        var state by mutableStateOf(ChatState(items = many, connection = ConnectionState.Online, loaded = true))
        var height by mutableStateOf(460)
        rule.setContent {
            PickleTheme {
                androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.height(height.dp)) {
                    ChatHomeScreen("삐뺘", state, {}, { _, _ -> }, {})
                }
            }
        }
        rule.onNodeWithText("말 30").assertIsDisplayed()
        state = state.copy(items = many + text("t31", "user", "말 31"))
        rule.onNodeWithText("말 31").assertIsDisplayed()
        // 키보드가 올라와 목록이 줄어든 것과 같다.
        height = 340
        rule.onNodeWithText("말 31").assertIsDisplayed()
    }

    @Test
    fun 바닥에_붙은_뒤_위쪽_말풍선이_높아져도_바닥으로_다시_붙는다() {
        val many = (1..30).map { text("t$it", if (it % 2 == 0) "user" else "pickle", "말 $it") }
        var state by mutableStateOf(ChatState(items = many, connection = ConnectionState.Online, loaded = true))
        rule.setContent {
            PickleTheme {
                androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.height(460.dp)) {
                    ChatHomeScreen("삐뺘", state, {}, { _, _ -> }, {})
                }
            }
        }
        rule.onNodeWithText("말 30").assertIsDisplayed()
        // 화면에 보이는 말풍선이 나중에 높아졌다(md 가 늘어난 것과 같다): 마지막 말이 입력창 밑으로 밀리면 안 된다(S15).
        val tall = (1..12).joinToString("\n") { "줄 $it" }
        state = state.copy(items = many.map { if (it.key == "t29") text("t29", "pickle", tall) else it })
        rule.onNodeWithText("말 30").assertIsDisplayed()
    }

    @Test
    fun 알림에서_온_카드로_옮기고_피클의_새_말에는_끌려_내려가지_않는다() {
        val card = ChatItem("m:card", "card", null, "pickle", "card", JsonObject(mapOf("cardId" to JsonPrimitive("p1"), "bundleRef" to JsonPrimitive("permission-card@1"))), 1)
        val before = (1..10).map { text("t$it", "pickle", "말 $it") }
        val after = (11..40).map { text("t$it", "pickle", "말 $it") }
        val snapshot = app.pickleclone.protocol.CardSnapshot(JsonObject(emptyMap()), 1)
        var state by mutableStateOf(ChatState(items = before + card + after, cards = mapOf("p1" to snapshot), connection = ConnectionState.Online, loaded = true))
        var focus by mutableStateOf<String?>(null)
        var focused = 0
        rule.setContent {
            PickleTheme {
                androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.height(460.dp)) {
                    ChatHomeScreen("삐뺘", state, {}, { _, _ -> }, {}, focusCardId = focus, onCardFocused = { focused++; focus = null })
                }
            }
        }
        rule.onNodeWithText("말 40").assertIsDisplayed()
        focus = "p1"
        rule.onNodeWithText("말 11").assertIsDisplayed()
        state = state.copy(items = state.items + text("t41", "pickle", "말 41"))
        rule.onNodeWithText("말 11").assertIsDisplayed()
        assertEquals(1, focused)
    }

    private fun card(id: String, bundle: String, seq: Long = 1) =
        ChatItem("m:$id", id, null, "pickle", "card", JsonObject(mapOf("cardId" to JsonPrimitive(id), "bundleRef" to JsonPrimitive(bundle))), seq)

    private val CARD_BUNDLES = listOf("permission-card", "vault-card").associate { name ->
        "$name@1" to parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/$name.bundle.json").readText())!!
    } + ("phone-call-card@3" to parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/phone-call-card-3.bundle.json").readText())!!) +
        ("takeover-card@1" to parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/takeover-card.bundle.json").readText())!!)

    private fun status(value: String) = app.pickleclone.protocol.CardSnapshot(JsonObject(mapOf("status" to JsonPrimitive(value))), 1)

    private fun showSmall(state: () -> ChatState, onLoadOlder: () -> Unit = {}, fontScale: Float = 1f) = rule.setContent {
        val density = androidx.compose.ui.platform.LocalDensity.current.density
        androidx.compose.runtime.CompositionLocalProvider(
            androidx.compose.ui.platform.LocalDensity provides androidx.compose.ui.unit.Density(density, fontScale),
        ) { PickleTheme {
            androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.height(460.dp)) {
                ChatHomeScreen("삐뺘", state(), {}, { _, _ -> }, {}, cards = CardsUi(CARD_BUNDLES, holdMillis = 0), onLoadOlder = onLoadOlder)
            }
        } }
    }

    private fun swipeUntilShown(value: String) {
        repeat(40) {
            if (rule.onAllNodesWithText(value).fetchSemanticsNodes().isNotEmpty()) return
            rule.onNode(hasScrollToNodeAction()).performTouchInput { swipeDown() }
        }
        rule.onNodeWithText(value).assertExists()
    }

    @Test
    fun 가로_화면에_자판이_떠_낮으면_머리글을_걷고_글칸을_남긴다() {
        var height by mutableStateOf(460.dp)
        rule.setContent {
            PickleTheme {
                androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.height(height)) {
                    ChatHomeScreen("삐뺘", ChatState(items = listOf(text("t1", "pickle", "말 1")), connection = ConnectionState.Online, loaded = true), {}, { _, _ -> }, {})
                }
            }
        }
        rule.onNodeWithText("삐뺘").assertIsDisplayed()
        rule.onNode(hasSetTextAction()).performTextInput("긴 글\n둘째 줄\n셋째 줄")
        height = 150.dp
        rule.onNodeWithText("삐뺘").assertDoesNotExist()
        val input = rule.onNode(hasSetTextAction()).assertIsDisplayed().fetchSemanticsNode()
        assertTrue(input.size.height >= with(rule.density) { 48.dp.roundToPx() })
    }

    @Test
    fun 글칸이_비었으면_새_확인_카드가_올_때_자판을_내리고_쓰던_글이_있으면_둔다() {
        var state by mutableStateOf(ChatState(items = listOf(text("t1", "pickle", "말 1")), connection = ConnectionState.Online, loaded = true))
        showSmall({ state })
        val composer = rule.onNode(hasSetTextAction())
        composer.performClick()
        composer.assertIsFocused()
        state = state.copy(items = state.items + card("p1", "permission-card@1"), cards = mapOf("p1" to status("open")))
        composer.assertIsNotFocused()
        composer.performClick()
        composer.performTextInput("잠깐")
        state = state.copy(items = state.items + card("p2", "permission-card@1"), cards = state.cards + ("p2" to status("open")))
        composer.assertIsFocused()
    }

    @Test
    fun 답할_카드_아래에_말이_이어져도_카드_제목이_위로_밀리지_않는다() {
        var state by mutableStateOf(ChatState(items = (1..10).map { text("t$it", "pickle", "말 $it") }, connection = ConnectionState.Online, loaded = true))
        showSmall({ state })
        rule.onNodeWithText("말 10").assertIsDisplayed()
        val open = app.pickleclone.protocol.CardSnapshot(JsonObject(mapOf("status" to JsonPrimitive("open"), "title" to JsonPrimitive("연습 전화"))), 1)
        state = state.copy(items = state.items + card("p1", "permission-card@1"), cards = mapOf("p1" to open))
        rule.onNodeWithText("연습 전화").assertIsDisplayed()
        state = state.copy(items = state.items + text("after", "pickle", (1..12).joinToString("\n\n") { "줄 $it" }))
        rule.onNodeWithText("연습 전화").assertIsDisplayed()
        // 내가 말하면 다시 바닥으로 간다.
        state = state.copy(items = state.items + text("mine", "user", "알겠어"))
        rule.onNodeWithText("알겠어").assertIsDisplayed()
    }

    @Test
    fun 지난_물음_카드를_두고도_새_카드가_닫히면_거기로_돌아가지_않고_새_결과가_보인다() {
        var state by mutableStateOf(ChatState(items = (1..10).map { text("t$it", "pickle", "말 $it") }, connection = ConnectionState.Online, loaded = true))
        showSmall({ state })
        rule.onNodeWithText("말 10").assertIsDisplayed()
        val ask = app.pickleclone.protocol.CardSnapshot(JsonObject(mapOf("status" to JsonPrimitive("open"), "title" to JsonPrimitive("지난 물음"))), 1)
        state = state.copy(items = state.items + card("q1", "permission-card@1", seq = 2), cards = mapOf("q1" to ask))
        rule.onNodeWithText("지난 물음").assertIsDisplayed()
        // 물음에 답하지 않은 채 통화가 끝나면 결과가 보인다.
        state = state.copy(items = state.items + phoneResult("p1", "첫 통화 결과\n" + (1..12).joinToString("\n") { "줄 $it" } + "\n첫 결과 끝", seq = 3))
        rule.onNodeWithText("첫 결과 끝", substring = true).assertIsDisplayed()
        // 새 확인 카드가 왔다가 닫혀도 지난 물음으로 옮기지 않는다.
        state = state.copy(items = state.items + card("p2", "permission-card@1", seq = 4), cards = state.cards + ("p2" to status("open")))
        rule.waitForIdle()
        state = state.copy(cards = state.cards + ("p2" to status("answered")))
        rule.waitForIdle()
        rule.onNodeWithText("지난 물음").assertIsNotDisplayed()
    }

    @Test
    fun 큰_새_전화_카드는_걸기_단추가_보이게_맞춘다() {
        var state by mutableStateOf(ChatState(items = (1..10).map { text("t$it", "pickle", "말 $it") }, connection = ConnectionState.Online, loaded = true))
        showSmall({ state }, fontScale = 1.6f)
        rule.onNodeWithText("말 10").assertIsDisplayed()
        val rows = JsonArray((1..8).map { JsonObject(mapOf("label" to JsonPrimitive("항목 $it"), "value" to JsonPrimitive("값 $it"))) })
        val call = app.pickleclone.protocol.CardSnapshot(
            JsonObject(
                mapOf(
                    "status" to JsonPrimitive("open"), "title" to JsonPrimitive("전화 걸기"), "name" to JsonPrimitive("바른치과"), "number" to JsonPrimitive("02-1234-5678"),
                    "rows" to rows, "approveLabel" to JsonPrimitive("걸기"), "when" to JsonPrimitive("now"), "actionId" to JsonPrimitive("a1"), "version" to JsonPrimitive(0),
                ),
            ),
            1,
        )
        state = state.copy(items = state.items + card("c1", "phone-call-card@3", seq = 2) + text("after", "pickle", "카드를 올렸어요"), cards = mapOf("c1" to call))
        rule.onNodeWithText("걸기").assertIsDisplayed()
        rule.onNodeWithText("안 걸기").assertIsDisplayed()
    }

    @Test
    fun 큰_새_직접_조작_카드는_단추가_보이게_맞춘다() {
        var state by mutableStateOf(ChatState(items = (1..10).map { text("t$it", "pickle", "말 $it") }, connection = ConnectionState.Online, loaded = true))
        showSmall({ state }, fontScale = 1.6f)
        rule.onNodeWithText("말 10").assertIsDisplayed()
        val takeover = app.pickleclone.protocol.CardSnapshot(
            JsonObject(
                mapOf(
                    "requestId" to JsonPrimitive("r1"), "status" to JsonPrimitive("open"), "host" to JsonPrimitive("shop.example"),
                    "reason" to JsonPrimitive("캡차가 나왔어요. ".repeat(6)), "holdUntil" to JsonPrimitive("2099-01-01T00:00:00Z"),
                ),
            ),
            1,
        )
        state = state.copy(items = state.items + card("k1", "takeover-card@1", seq = 2) + text("after", "pickle", "카드를 올렸어요"), cards = mapOf("k1" to takeover))
        rule.onNodeWithText("그만두기").assertIsDisplayed()
    }

    @Test
    fun 입력하던_중에_문서를_열면_자판을_내린다() {
        var viewer by mutableStateOf<app.pickleclone.protocol.ViewerState?>(null)
        rule.setContent {
            PickleTheme {
                ChatHomeScreen("삐뺘", ChatState(connection = ConnectionState.Online, loaded = true), {}, { _, _ -> }, {}, viewer = viewer)
            }
        }
        val composer = rule.onNode(hasSetTextAction())
        composer.performClick()
        composer.assertIsFocused()
        viewer = app.pickleclone.protocol.ViewerState.Failed("a1", notFound = false)
        composer.assertIsNotFocused()
    }

    @Test
    fun 위로_올리면_앞의_대화를_부르고_붙어도_읽던_자리가_그대로다() {
        fun talk(range: IntRange) = range.map { text("t$it", "pickle", "말 $it") }
        var state by mutableStateOf(ChatState(items = talk(51..100), connection = ConnectionState.Online, loaded = true, older = OlderHistory.More))
        var asked = 0
        showSmall({ state }, onLoadOlder = { asked++; state = state.copy(older = OlderHistory.Loading) })
        rule.onNodeWithText("말 100").assertIsDisplayed()
        assertEquals(0, asked)
        swipeUntilShown("말 51")
        rule.onNodeWithContentDescription("지난 대화를 불러오는 중").assertExists()
        assertEquals(1, asked)
        val top = rule.onNodeWithText("말 51").fetchSemanticsNode().positionInRoot.y
        state = state.copy(items = talk(1..100), older = OlderHistory.Start)
        rule.onNodeWithText("말 51").assertIsDisplayed()
        assertEquals(top, rule.onNodeWithText("말 51").fetchSemanticsNode().positionInRoot.y, 1f)
        swipeUntilShown("대화의 처음")
        rule.onNodeWithText("말 1").assertIsDisplayed()
    }

    @Test
    fun 앞_대화를_못_불러오면_다시_시도가_보인다() {
        var asked = 0
        showSmall(
            { ChatState(items = (1..30).map { text("t$it", "pickle", "말 $it") }, connection = ConnectionState.Online, loaded = true, older = OlderHistory.Failed) },
            onLoadOlder = { asked++ },
        )
        rule.onNodeWithText("지난 대화를 불러오지 못했어요").assertIsDisplayed()
        rule.onNodeWithText("다시 시도").performClick()
        assertEquals(1, asked)
    }

    @Test
    fun 답할_카드가_화면_밖이면_표시가_보이고_누르면_간다() {
        val items = listOf(card("p1", "permission-card@1")) + (1..30).map { text("t$it", "pickle", "말 $it") }
        var state by mutableStateOf(ChatState(items = items, cards = mapOf("p1" to status("open")), connection = ConnectionState.Online, loaded = true))
        showSmall({ state })
        rule.onNodeWithText("말 30").assertIsDisplayed()
        rule.onNodeWithText("답할 카드").performClick()
        rule.onNodeWithText("말 1").assertIsDisplayed()
        rule.onNodeWithText("답할 카드").assertDoesNotExist()
        state = state.copy(items = state.items + text("t31", "pickle", "말 31"))
        rule.onNodeWithText("말 1").assertIsDisplayed()
        state = state.copy(cards = mapOf("p1" to status("answered")))
        rule.onNodeWithText("답할 카드").assertDoesNotExist()
    }

    @Test
    fun 불러온_범위_밖의_답할_카드는_누르면_나올_때까지_불러와_간다() {
        fun talk(range: IntRange) = range.map { text("t$it", "pickle", "말 $it") }
        var state by mutableStateOf(ChatState(items = talk(31..60), openCards = listOf("p1"), cards = mapOf("p1" to status("open")), connection = ConnectionState.Online, loaded = true, older = OlderHistory.More))
        var asked = 0
        showSmall({ state }, onLoadOlder = { asked++; state = state.copy(older = OlderHistory.Loading) })
        rule.onNodeWithText("답할 카드").performClick()
        rule.waitForIdle()
        assertEquals(1, asked)
        state = state.copy(older = OlderHistory.Failed)
        rule.onNodeWithText("다시 시도").performClick()
        rule.waitForIdle()
        assertEquals(2, asked)
        state = state.copy(items = talk(21..60), older = OlderHistory.More)
        rule.waitForIdle()
        assertEquals(3, asked)
        state = state.copy(items = listOf(card("p1", "permission-card@1")) + talk(1..60), older = OlderHistory.Start)
        rule.onNodeWithText("말 1").assertIsDisplayed()
        rule.onNodeWithText("답할 카드").assertDoesNotExist()
    }

    @Test
    fun 범위_밖의_카드가_닫히면_표시가_없어진다() {
        var state by mutableStateOf(ChatState(items = listOf(text("t1", "pickle", "말 1")), openCards = listOf("p1"), cards = mapOf("p1" to status("open")), connection = ConnectionState.Online, loaded = true))
        showSmall({ state })
        rule.onNodeWithText("답할 카드").assertExists()
        state = state.copy(cards = mapOf("p1" to status("answered")))
        rule.onNodeWithText("답할 카드").assertDoesNotExist()
    }

    @Test
    fun 알림의_카드가_범위_밖이면_불러와_간다() {
        fun talk(range: IntRange) = range.map { text("t$it", "pickle", "말 $it") }
        var state by mutableStateOf(ChatState(items = talk(31..60), cards = mapOf("p1" to status("open")), connection = ConnectionState.Online, loaded = true, older = OlderHistory.More))
        var focused = 0
        rule.setContent {
            PickleTheme {
                androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.height(460.dp)) {
                    ChatHomeScreen("삐뺘", state, {}, { _, _ -> }, {}, cards = CardsUi(CARD_BUNDLES, holdMillis = 0), focusCardId = "p1", onCardFocused = { focused++ }, onLoadOlder = { state = state.copy(items = listOf(card("p1", "permission-card@1")) + talk(1..60), older = OlderHistory.Start) })
                }
            }
        }
        rule.onNodeWithText("말 1").assertIsDisplayed()
        assertEquals(1, focused)
    }

    @Test
    fun 열린_입력_카드를_보는_동안에는_새_말이_화면을_옮기지_않는다() {
        val items = (1..30).map { text("t$it", "pickle", "말 $it") } + card("v1", "vault-card@1")
        var state by mutableStateOf(ChatState(items = items, cards = mapOf("v1" to status("open")), connection = ConnectionState.Online, loaded = true))
        showSmall({ state })
        rule.onNodeWithText("말 30").assertIsDisplayed()
        val y = rule.onNodeWithText("말 30").fetchSemanticsNode().positionInRoot.y
        val tall = (1..20).joinToString("\n") { "줄 $it" }
        state = state.copy(items = state.items + text("t31", "pickle", tall))
        assertEquals(y, rule.onNodeWithText("말 30").fetchSemanticsNode().positionInRoot.y, 1f)
        // 카드가 닫히면 다시 바닥에 붙는다.
        state = state.copy(cards = mapOf("v1" to status("answered")))
        rule.onNodeWithText("말 30").assertIsNotDisplayed()
    }

    @Test
    fun 답을_보낸_카드는_버튼_대신_내_답과_진행을_보인다() {
        val body = """{"requestId":"r1","emoji":"🛒","title":"주문할까요?","rows":[],"options":[{"id":"o1","label":"주문하기"},{"id":"o2","label":"그만두기","declines":true}],"status":"open"}"""
        val card = app.pickleclone.protocol.CardSnapshot(kotlinx.serialization.json.Json.parseToJsonElement(body), 1)
        var state by mutableStateOf(ChatState(items = listOf(card("p1", "permission-card@1")), cards = mapOf("p1" to card), connection = ConnectionState.Online, loaded = true))
        showSmall({ state })
        rule.onNodeWithText("주문하기").assertIsEnabled()
        rule.onNodeWithText("허락이 필요해요").assertExists()
        state = state.copy(answering = setOf("r1"), pressed = mapOf("r1" to "o1"))
        rule.onNodeWithText("내 답: 주문하기").assertExists()
        rule.onNodeWithText("주문하기").assertDoesNotExist()
        rule.onNodeWithText("그만두기").assertDoesNotExist()
        rule.onNodeWithText("허락이 필요해요").assertDoesNotExist()
        rule.onNodeWithText("보내는 중").assertExists()
        state = state.copy(answerReceived = setOf("r1"))
        rule.onNodeWithText("반영을 기다리는 중").assertExists()
        rule.onNodeWithText("보내지 못했어요", substring = true).assertDoesNotExist()
        state = state.copy(answering = emptySet(), answerReceived = emptySet(), answerUnconfirmed = setOf("r1"))
        rule.onNodeWithText("반영을 확인하지 못했어요").assertExists()
        rule.onNodeWithText("내 답: 주문하기").assertExists()
        // 다시 해도 되는 선택지면 버튼을 다시 연다.
        rule.onNodeWithText("주문하기").assertIsEnabled()
    }

    @Test
    fun 결제_카드는_확정을_확인하지_못해도_버튼을_다시_열지_않는다() {
        val body = """{"requestId":"r1","title":"주문할까요?","rows":[],"options":[{"id":"o1","label":"주문하기","unconfirmedText":"주문 내역을 확인해 주세요."}],"status":"open"}"""
        val card = app.pickleclone.protocol.CardSnapshot(kotlinx.serialization.json.Json.parseToJsonElement(body), 1)
        val state = ChatState(
            items = listOf(card("p1", "permission-card@1")), cards = mapOf("p1" to card), connection = ConnectionState.Online, loaded = true,
            answerUnconfirmed = setOf("r1"), pressed = mapOf("r1" to "o1"),
        )
        showSmall({ state })
        rule.onNodeWithText("주문 내역을 확인해 주세요.").assertExists()
        rule.onNodeWithText("주문하기").assertDoesNotExist()
    }

    @Test
    fun 카드_번호가_든_글은_칸이_오류가_되고_보내기가_꺼진다() {
        show(ChatState(loaded = true, connection = ConnectionState.Online))
        rule.onNodeWithContentDescription("메시지를 입력하세요").performTextInput("4111 1111 1111 1111")
        rule.onNodeWithContentDescription("보내기").assertIsNotEnabled()
        rule.onNodeWithContentDescription("메시지를 입력하세요").assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Error))
        rule.onNodeWithText("카드 번호는 채팅에 적지 말고", substring = true).assertExists()
    }

    @Test
    fun 선택지가_넷보다_많으면_옵션_더_보기로_펼치고_숨긴다() {
        val options = JsonArray((1..6).map { JsonObject(mapOf("id" to JsonPrimitive("o$it"), "title" to JsonPrimitive("선택 $it"), "description" to JsonPrimitive(""))) })
        val item = ChatItem("m:1", "1", null, "pickle", "choice", JsonObject(mapOf("text" to JsonPrimitive("골라 주세요"), "options" to options)), 1)
        show(ChatState(items = listOf(item), loaded = true, connection = ConnectionState.Online))
        rule.onNodeWithText("6. 선택 6").assertDoesNotExist()
        rule.onNodeWithText("옵션 더 보기").performClick()
        rule.onNodeWithText("6. 선택 6").assertExists()
        rule.onNodeWithText("옵션 숨기기").performClick()
        rule.onNodeWithText("6. 선택 6").assertDoesNotExist()
    }

    @Test
    fun 본문에_넣기는_쓰던_글_뒤에_초안을_잇는다() {
        val body = JsonObject(mapOf("text" to JsonPrimitive("이렇게 보내 보세요."), "drafts" to JsonArray(listOf(JsonPrimitive("내일 봬요.")))))
        val sent = mutableListOf<String>()
        show(ChatState(items = listOf(ChatItem("m:1", "1", null, "pickle", "text", body, 1)), loaded = true, connection = ConnectionState.Online), sent)
        rule.onNodeWithContentDescription("메시지를 입력하세요").performTextInput("안녕하세요.")
        rule.onNodeWithText("본문에 넣기").performClick()
        rule.onNodeWithContentDescription("보내기").performClick()
        assertEquals(listOf("안녕하세요.\n내일 봬요."), sent)
    }

    @Test
    fun 답_속의_연결_앱_이름을_누를_수_있다() {
        var opened = 0
        rule.setContent { PickleTheme { app.pickleclone.designsystem.MarkdownText("Gmail", androidx.compose.ui.graphics.Color.Black, names = listOf("Gmail"), onName = { opened++ }) } }
        rule.onNodeWithText("Gmail").performClick()
        rule.runOnIdle { assertEquals(1, opened) }
    }

    @Test
    fun 가입_선택지에_답만_한_채팅에는_할_일_추천이_보인다() {
        val answer = text("4", "user", "필요할 때만").copy(clientId = "choice:c1")
        show(ChatState(items = listOf(text("1", "pickle", "안녕하세요"), choice("2", selected = "c"), answer, text("5", "pickle", "좋아요")), loaded = true, connection = ConnectionState.Online))
        rule.onNodeWithText("오늘의 주요 뉴스를 요약해 줘").assertExists()
    }
}

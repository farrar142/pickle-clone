package app.pickleclone

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.protocol.CardSnapshot
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.ConnectionState
import app.pickleclone.ui.CardsUi
import app.pickleclone.ui.ChatHomeScreen
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/** 허락·일정·연결·브리핑·연습 전화 카드를 그린다. 그림 파일은 [ChatScreenshotTest] 처럼 폴더를 줄 때만 남긴다. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "+w360dp-h800dp-xhdpi")
class CardScreenshotTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val bundles = listOf("permission-card", "calendar-add-card", "connect-card", "briefing-card", "phone-call-card").associate { name ->
        "$name@2" to parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/$name-2.bundle.json").readText())!!
    }

    private fun scene(vararg cards: Pair<String, String>, chat: (ChatState) -> ChatState = { it }): ChatState {
        val items = cards.mapIndexed { i, (name, _) ->
            ChatItem("m:$i", "$i", null, "pickle", "card", Json.parseToJsonElement("""{"cardId":"c$i","bundleRef":"$name@2"}""").jsonObject, i.toLong())
        }
        val states = cards.mapIndexed { i, (_, state) -> "c$i" to CardSnapshot(Json.parseToJsonElement(state), 1) }.toMap()
        return chat(ChatState(items = items, cards = states, loaded = true, connection = ConnectionState.Online))
    }

    private fun permission(id: String, more: String = "") = "permission-card" to
        """{"requestId":"$id","emoji":"🛒","title":"「가람마트」 주문","status":"open",
        "rows":[{"label":"가게","value":"가람마트"},{"label":"상품","value":"우유 2개, 식빵 1개"},{"label":"금액","value":"12,400원","kind":"amount"}],
        "options":[{"id":"ok","label":"주문하기","myAnswer":"내 답: 주문하기","unconfirmedText":"주문됐는지 아직 몰라요. 다시 주문하지 말고 가게의 주문 내역을 확인해 주세요."},{"id":"no","label":"주문하지 않기"}]$more}"""

    private fun calendar(status: String, text: String?) = "calendar-add-card" to
        """{"actionId":"a1","version":1,"title":"일정에 넣을까요?","status":"$status","source":"메일에서 가져온 내용 · 동네 치과","quote":"치과",
        "rows":[{"label":"제목","value":"치과"},{"label":"시각","value":"12월 25일 (금) 15:00 ~ 16:00"}],
        "approveLabel":"${if (status == "failed") "다시 넣기" else "일정에 넣기"}"${text?.let { ""","statusText":"$it"""" }.orEmpty()}}"""

    private fun phone(status: String, text: String?) = "phone-call-card" to
        """{"actionId":"a1","version":1,"title":"연습 전화를 걸까요?","body":"실제로 전화가 가지 않아요. 내 앱에서 내가 받아요","status":"$status","approveLabel":"연습 전화 걸기",
        "rows":[{"label":"상대","value":"동네 치과"},{"label":"용건","value":"진료 예약"},{"label":"확정해도 되는 조건","value":"12월 26일 오후 7시"},{"label":"알려 줄 것","value":"없음"}],
        "statusText":${text?.let { """"$it"""" }}}"""

    private val scenes = listOf(
        "phone-open" to scene(phone("open", null)),
        "phone-ended" to scene(phone("done", "걸게요"), phone("dismissed", "걸지 않았어요")),
        "permission-open" to scene(permission("r1")),
        "permission-choice" to scene(
            "permission-card" to
                """{"requestId":"r1","emoji":"🔑","title":"login.example.com 로그인 방법","status":"open",
                "rows":[{"label":"사이트","value":"login.example.com"},{"label":"다른 방법","value":"이메일 링크, 전화번호 인증, 패스키, 회사 계정(외부 OIDC)"}],
                "options":[{"id":"o1","label":"구글로 계속하기"},{"id":"o2","label":"아이디·비밀번호"},{"id":"o3","label":"그만두기"}]}""",
        ),
        "permission-answered" to scene(
            permission("r1", ""","status":"answered","resultText":"주문하기로 답했어요","result":"answered""""),
            permission("r2", ""","status":"answered","resultText":"주문하지 않았어요","result":"no","resultNote":"내 답: 하나만 주문해 주세요""""),
        ),
        "permission-pending" to scene(permission("r1"), permission("r2")) {
            it.copy(answering = setOf("r1"), answerReceived = setOf("r1"), answerUnconfirmed = setOf("r2"), pressed = mapOf("r1" to "ok", "r2" to "ok"))
        },
        "calendar-open" to scene(calendar("open", null)),
        "calendar-ended" to scene(calendar("done", "일정에 넣었어요"), calendar("failed", "일정에 넣지 못했어요")),
        "connect" to scene(
            "connect-card" to
                """{"actionId":"a1","version":1,"provider":"google","title":"메일을 연결할까요?","body":"연결하면 택배 메일을 찾아 알려 드려요.","scopeText":"메일은 읽기만 하고 보내거나 지우지 않아요.","buttonLabel":"연결하기","status":"open"}""",
        ),
        "briefing" to scene(
            "briefing-card" to
                """{"title":"오늘 브리핑","sections":[{"title":"할 일","lines":["치과 15:00"],"external":false},{"title":"메일","lines":["택배가 내일 도착해요"],"external":true}]}""",
        ),
    )

    @Test
    fun 카드() {
        var shown by mutableStateOf(0)
        rule.setContent {
            PickleTheme { key(shown) { ChatHomeScreen("콩이", scenes[shown].second, {}, { _, _ -> }, {}, cards = CardsUi(bundles, holdMillis = 0)) } }
        }
        val dir = System.getProperty("pickle.screenshotDir").orEmpty()
        scenes.forEachIndexed { i, (name, _) ->
            shown = i
            rule.waitForIdle()
            val view = rule.activity.window.decorView
            val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
            view.draw(Canvas(bitmap))
            if (dir.isEmpty()) return@forEachIndexed
            File(dir).mkdirs()
            File(dir, "card-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }
}

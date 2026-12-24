package kr.co.sandcorp.pickle

import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import java.io.File
import kr.co.sandcorp.pickle.designsystem.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog

/**
 * 공통 부품(docs/design/system.md 의 부품 표)을 하나씩 그린다. 늘 그려 보고, 그림 파일은 폴더를 줄 때만 남긴다:
 * ./gradlew :app:testProdDebugUnitTest --tests '*ComponentScreenshotTest' -Ppickle.screenshotDir=<폴더> (android/ 기준)
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h640dp-xhdpi")
class ComponentScreenshotTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val parts: List<Pair<String, @Composable () -> Unit>> = listOf(
        "buttons" to {
            Column {
                ButtonKind.entries.forEach { PickleButton(it.name, {}, kind = it) }
                PickleButton("못 누름", {}, enabled = false)
                AddButton("연락처 추가", {})
            }
        },
        "decision" to { DecisionButtons("주문하기", {}, "주문하지 않기", {}, extra = "다른 말 하기") },
        "call-buttons" to {
            Row(horizontalArrangement = Arrangement.SpaceEvenly) {
                CallButton("스피커", R.drawable.ic_speaker, {}, on = true)
                CallButton("음소거", PickleIcons.Mic, {}, on = false)
                CallButton("종료", R.drawable.ic_call_end, {}, danger = true)
            }
        },
        "headers" to {
            Column {
                ScreenHeader("나리", onBack = {}, line = true)
                TabHeader("연락처")
                PickleHeader("콩이", status = "웹 둘러보는 중")
                PickleHeader("콩이", status = "내 허락이 필요해요", ask = true)
            }
        },
        "tabs" to {
            Column {
                TopTabs(listOf("아티팩트", "미디어"), 0, {})
                TopTabs(listOf("최소", "중간", "최고"), 1, {}, marked = 0, mark = "사용 중")
                BottomTabs(listOf(BottomTab("채팅", PickleIcons.Tab.Chat), BottomTab("둘러보기", PickleIcons.Tab.Explore), BottomTab("나의 피클", PickleIcons.Tab.My)), 1, {})
            }
        },
        "list" to {
            Column {
                SectionTitle("용건")
                ListRow("나리", detail = "친한 사이", onClick = {}, leading = { InitialAvatar("나리") }, trailing = { Chevron() })
                ListRow("아직 없는 기능", enabled = false)
                SwitchRow("알림", true, {})
                SwitchRow("브리핑", false, {})
            }
        },
        "cards" to {
            Column(verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                CardState.entries.forEach { StatusCard(it, band = it.name) { Text("주말 실내 데이트 코스 3개") } }
            }
        },
        "results" to {
            Column {
                ResultKind.entries.forEach { ResultLine(it, it.name) }
                QuoteBlock("나리님의 피클") { Text("토요일 저녁 7시 괜찮아요?") }
            }
        },
        "errors" to {
            Column {
                ErrorBox("끊으면 되돌릴 수 없어요")
                PickleField("26:00", {}, "시각", error = "시각을 다시 확인해 주세요")
                PickleField("나리", {}, "별명")
                Progress()
                Progress(small = true)
            }
        },
        "failed" to { LoadFailed("목록을 불러오지 못했어요", {}) },
        "done" to { ScreenState(ScreenStateKind.Done, "다 했어요", action = "닫기") },
        "waiting" to { ScreenState(ScreenStateKind.Waiting, "화면을 여는 중") },
        "dock" to {
            BottomDock {
                PickleButton("확인", {}, Modifier.fillMaxWidth())
                PickleButton("이미 가입했어요", {}, Modifier.fillMaxWidth(), ButtonKind.Text)
            }
        },
        "empty" to { EmptyView("아직 연락처가 없어요", pickle = true) },
    )

    private fun save(view: View, name: String) {
        rule.waitForIdle()
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        val dir = System.getProperty("pickle.screenshotDir").orEmpty()
        if (dir.isEmpty()) return
        File(dir).mkdirs()
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun shootAll(theme: String) {
        var shown by mutableStateOf(0)
        var dialog by mutableStateOf(false)
        rule.setContent {
            PickleTheme {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    Box { parts[shown].second() }
                    if (dialog) PickleConfirmDialog("나리님을 차단할까요?", "차단", {}, {}, message = "말을 더 받지 않아요.", danger = true)
                }
            }
        }
        parts.forEachIndexed { i, (name, _) ->
            shown = i
            save(rule.activity.window.decorView, "$name-$theme")
        }
        dialog = true
        rule.waitForIdle()
        save(ShadowDialog.getLatestDialog().window!!.decorView, "confirm-$theme")
    }

    @Test
    fun 밝은_화면() = shootAll("light")

    @Test
    @Config(qualifiers = "+night")
    fun 어두운_화면() = shootAll("dark")
}

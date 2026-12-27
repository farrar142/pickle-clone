package app.pickleclone

import app.pickleclone.ui.LocalAppVersion
import androidx.compose.runtime.CompositionLocalProvider
import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import androidx.activity.ComponentActivity
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import java.io.File
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ArchiveState
import app.pickleclone.protocol.Artifact
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.LoggedInDevice
import app.pickleclone.protocol.ViewerState
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.NotificationSetting
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * 보관함·나의 피클 화면을 그린다. 그림 파일은 폴더를 줄 때만 남긴다:
 * ./gradlew :app:testProdDebugUnitTest --tests '*ArchiveMyScreenshotTest' -Ppickle.screenshotDir=<폴더> (android/ 기준)
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xhdpi")
class ArchiveMyScreenshotTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>(screenEffects())

    private val documents = listOf(
        Artifact("a1", "t1", "크리스마스 선물 후보 비교.md", "text/markdown", 3277, "2026-12-24T00:00:00Z"),
        Artifact("a2", "t2", "주말 실내 데이트 코스.md", "text/markdown", 1843, "2026-12-23T00:00:00Z"),
    )

    private fun show(archive: ArchiveState = ArchiveState(items = documents, loaded = true), viewer: ViewerState? = null) {
        rule.setContent {
            CompositionLocalProvider(LocalAppVersion provides BuildConfig.VERSION_NAME) {
                PickleTheme {
                    Surface(color = MaterialTheme.colorScheme.background) {
                        ChatHomeScreen(
                            "콩이", ChatState(), {}, { _, _ -> }, {}, archive = archive, viewer = viewer,
                            loadDevices = { listOf(LoggedInDevice("d1", "Pixel 9", "0.1.0", current = true), LoggedInDevice("d2", "SM-S928N", "0.1.0", "2026-12-20T00:00:00Z")) },
                            notifications = NotificationSetting(save = { false }, loadPeer = { false }),
                        )
                    }
                }
            }
        }
    }

    private fun save(name: String) {
        rule.waitForIdle()
        val view: View = rule.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        val dir = System.getProperty("pickle.screenshotDir").orEmpty()
        if (dir.isEmpty()) return
        File(dir).mkdirs()
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun tap(text: String) = rule.onNodeWithText(text).performScrollTo().performClick()

    private fun back() = rule.onNodeWithContentDescription("뒤로").performClick()

    private fun shootMy(suffix: String) {
        rule.onNodeWithText("나의 피클").performClick()
        save("my-01-list$suffix")
        tap("계정 보호")
        save("my-02-account$suffix")
        rule.onNodeWithText("로그인된 기기").performClick()
        save("my-03-devices$suffix")
        rule.onNodeWithText("Pixel 9에서 로그아웃").performClick()
        rule.onNodeWithText("취소").performClick()
        back()
        back()
        tap("알림 설정")
        rule.onNodeWithText("작업 끝").performClick()
        save("my-05-notifications$suffix")
        back()
    }

    @Test
    fun 보관함과_나의_피클() {
        show()
        rule.onNodeWithText("보관함").performClick()
        save("archive-01-list")
        rule.onNodeWithText("미디어").performClick()
        save("archive-04-media")
        shootMy("")
    }

    @Test
    @Config(qualifiers = "+night")
    fun 어두운_화면() {
        show()
        rule.onNodeWithText("보관함").performClick()
        save("archive-01-list-dark")
        shootMy("-dark")
    }

    @Test
    fun 문서_열기_실패() {
        show(viewer = ViewerState.Failed("a1", notFound = false, name = documents[0].name, offline = true))
        save("archive-08-viewer-failed")
    }

    @Test
    fun 목록_실패() {
        show(ArchiveState(error = true))
        rule.onNodeWithText("보관함").performClick()
        save("archive-05-error")
    }

    @Test
    @Config(qualifiers = "w320dp-h480dp-xhdpi", fontScale = 2f)
    fun 좁고_글씨가_큰_나의_피클() {
        show()
        rule.onNodeWithText("나의 피클").performClick()
        save("my-01-list-narrow")
    }
}

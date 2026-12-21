package kr.co.sandcorp.pickle.debug

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import java.io.File
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * 디자인 미리보기의 라이트·다크 스크린샷. 평소 시험에서는 건너뛴다.
 * 찍기: ./gradlew :app:testDebugUnitTest --tests '*DesignPreviewScreenshotTest*' -Ppickle.screenshotDir=../docs/design/screenshots (android/ 기준)
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w400dp-h860dp-xxhdpi")
class DesignPreviewScreenshotTest {
    @get:Rule
    val rule = createAndroidComposeRule<DesignPreviewActivity>()

    private fun shoot(name: String) {
        val dir = System.getProperty("pickle.screenshotDir").orEmpty()
        assumeTrue("pickle.screenshotDir 가 없어 건너뜀", dir.isNotEmpty())
        rule.waitForIdle()
        val view = rule.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(dir).mkdirs()
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test
    fun 라이트() = shoot("design-light")

    @Test
    @Config(qualifiers = "+night")
    fun 다크() = shoot("design-dark")
}

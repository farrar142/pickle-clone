package app.pickleclone

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.Density
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.PickleTimeDialog
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog
import java.io.File

/** 가장 좁고 큰 조건(폭 320dp·어두운 화면·글자 200%)에서 시각 고르기의 시계판과 단추에 닿는다. */
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w320dp-h640dp-night-xhdpi")
class TimeDialogTest {
    @get:Rule
    val rule = createComposeRule()

    @Test
    fun 큰_글씨의_좁은_어두운_화면에서_지금_값에서_골라_받는다() {
        var picked: String? = null
        rule.setContent {
            val density = LocalDensity.current.density
            CompositionLocalProvider(LocalDensity provides Density(density, 2f)) {
                PickleTheme {
                    PickleTimeDialog("브리핑 받을 시각", "08:05", "이 시각에 받기", { picked = it }, "취소", {})
                }
            }
        }
        // 안쪽·바깥쪽 고리의 끝 숫자가 모두 화면 안이다.
        rule.onNodeWithContentDescription("18 hours").assertIsDisplayed()
        rule.onNodeWithContentDescription("12 hours").assertIsDisplayed()
        save()
        rule.onNodeWithText("이 시각에 받기").performScrollTo().performClick()
        assertEquals("08:05", picked)
    }

    /** 폴더를 줄 때만 그림을 남긴다(`-Ppickle.screenshotDir`). */
    private fun save() {
        val dir = System.getProperty("pickle.screenshotDir")?.ifEmpty { null } ?: return
        rule.runOnIdle {
            val view = ShadowDialog.getLatestDialog().window!!.decorView
            val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
            view.draw(Canvas(bitmap))
            File(dir, "time-dialog.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }
}

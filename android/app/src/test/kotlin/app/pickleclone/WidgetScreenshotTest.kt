package app.pickleclone

import android.appwidget.AppWidgetManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Bundle
import android.view.View
import androidx.test.core.app.ApplicationProvider
import app.pickleclone.designsystem.pickleLookPng
import app.pickleclone.protocol.PickleLook
import app.pickleclone.widget.AndroidWidgetSnapshot
import app.pickleclone.widget.LargeWidget
import app.pickleclone.widget.SmallWidget
import app.pickleclone.widget.updateWidgets
import java.io.File
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** `-Ppickle.screenshotDir` 를 주면 위젯 그림을 남긴다. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = SignedInApp::class, qualifiers = "+ko-rKR-xhdpi")
class WidgetScreenshotTest {
    private val app get() = ApplicationProvider.getApplicationContext<SignedInApp>()

    @After
    fun shutdown() = app.fake.shutdown()

    @Test
    fun 위젯_2x1과_4x2() {
        val dir = System.getProperty("pickle.screenshotDir").orEmpty()
        if (dir.isEmpty()) return
        val widgets = shadowOf(AppWidgetManager.getInstance(app))
        // 다크 모드가 바뀌면 런처는 새로 그린다. 있던 뷰에 덧입히지 않게 그때마다 새로 만든다.
        fun small() = widgets.getViewFor(widgets.createWidget(SmallWidget::class.java, R.layout.widget_small))
        fun large(): View {
            val id = widgets.createWidget(LargeWidget::class.java, R.layout.widget_large)
            AppWidgetManager.getInstance(app).updateAppWidgetOptions(id, Bundle().apply { putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 320) })
            updateWidgets(app)
            return widgets.getViewFor(id)
        }
        val looks = mapOf("default" to null, "plain-blue" to PickleLook(kind = "plain", color = "blue"), "shape-heart-pink" to PickleLook(kind = "shape", color = "pink", shape = "heart"))
        for (mode in listOf("notnight", "night")) {
            RuntimeEnvironment.setQualifiers("+$mode")
            for ((case, look) in looks) {
                if (look == null) AndroidWidgetSnapshot(app).clear() else AndroidWidgetSnapshot(app).write("민지", look, pickleLookPng(look))
                val name = "widget-$case-${if (mode == "night") "dark" else "light"}"
                shoot(small(), 160, 88, File(dir, "$name-2x1.png"))
                shoot(large(), 320, 160, File(dir, "$name-4x2.png"))
            }
        }
        RuntimeEnvironment.setFontScale(2f)
        app.onConfigurationChanged(app.resources.configuration)
        shoot(small(), 160, 88, File(dir, "widget-fontscale2-2x1.png"))
        shoot(large(), 320, 160, File(dir, "widget-fontscale2-4x2.png"))
    }

    private fun shoot(view: View, width: Int, height: Int, file: File) {
        fun px(dp: Int) = (dp * view.resources.displayMetrics.density).toInt()
        view.measure(View.MeasureSpec.makeMeasureSpec(px(width), View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(px(height), View.MeasureSpec.EXACTLY))
        view.layout(0, 0, px(width), px(height))
        val bitmap = Bitmap.createBitmap(px(width), px(height), Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        file.parentFile?.mkdirs()
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}

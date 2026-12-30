package app.pickleclone

import android.content.ComponentName
import android.content.pm.ActivityInfo
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class LaunchModeTest {
    /** singleTop 이면 Custom Tab 위로 온 로그인 복귀 링크가 화면을 하나 더 쌓아, 로그아웃 뒤 뒤로가기가 옛 화면으로 간다(F11). */
    @Test
    fun 로그인_복귀_링크는_기존_화면으로_돌아온다() {
        val ctx = ApplicationProvider.getApplicationContext<android.content.Context>()
        val info = ctx.packageManager.getActivityInfo(ComponentName(ctx, MainActivity::class.java), 0)
        assertEquals(ActivityInfo.LAUNCH_SINGLE_TASK, info.launchMode)
    }

    /** 다시 만들면 입력 카드에 넣던 값이 사라진다: 값은 메모리에만 있다. */
    @Test
    fun 밝기_글씨_화면_크기_휴대폰_언어가_바뀌어도_화면을_다시_만들지_않는다() {
        val ctx = ApplicationProvider.getApplicationContext<android.content.Context>()
        val handled = ctx.packageManager.getActivityInfo(ComponentName(ctx, MainActivity::class.java), 0).configChanges
        for (change in listOf(ActivityInfo.CONFIG_UI_MODE, ActivityInfo.CONFIG_FONT_SCALE, ActivityInfo.CONFIG_DENSITY, ActivityInfo.CONFIG_SCREEN_SIZE, ActivityInfo.CONFIG_SMALLEST_SCREEN_SIZE, ActivityInfo.CONFIG_LOCALE, ActivityInfo.CONFIG_LAYOUT_DIRECTION)) {
            assertEquals(change, handled and change)
        }
    }
}

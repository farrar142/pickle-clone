package kr.co.sandcorp.pickle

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
}

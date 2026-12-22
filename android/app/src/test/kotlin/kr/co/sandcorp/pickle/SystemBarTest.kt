package kr.co.sandcorp.pickle

import androidx.activity.ComponentActivity
import androidx.core.view.WindowCompat
import kr.co.sandcorp.pickle.ui.matchSystemBarIcons
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 상태 표시줄·탐색 막대의 아이콘은 배경의 밝기를 따른다(#308). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class SystemBarTest {
    private fun lightBars(): Pair<Boolean, Boolean> {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).create().get()
        activity.matchSystemBarIcons()
        val window = activity.window
        val bars = WindowCompat.getInsetsController(window, window.decorView)
        return bars.isAppearanceLightStatusBars to bars.isAppearanceLightNavigationBars
    }

    @Test
    fun 밝은_배경에서는_어두운_아이콘() = assertEquals(true to true, lightBars())

    @Test
    @Config(qualifiers = "night")
    fun 어두운_배경에서는_밝은_아이콘() = assertEquals(false to false, lightBars())
}

package kr.co.sandcorp.pickle.ui

import android.app.Activity
import android.content.res.Configuration
import androidx.core.view.WindowCompat
import kr.co.sandcorp.pickle.R

/** 상태 표시줄·탐색 막대의 아이콘을 배경 밝기에 맞춘다. 테마 속성에만 맡기지 않는다(#308). */
internal fun Activity.matchSystemBarIcons() {
    val light = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK != Configuration.UI_MODE_NIGHT_YES
    WindowCompat.getInsetsController(window, window.decorView).apply {
        isAppearanceLightStatusBars = light
        isAppearanceLightNavigationBars = light
    }
}

/** 다시 만들지 않고 밝기가 바뀌면 테마가 칠한 창 색이 남는다. 새 값으로 다시 칠한다. */
@Suppress("DEPRECATION")
internal fun Activity.repaintSystemBars() {
    val color = getColor(R.color.window_background)
    window.setBackgroundDrawableResource(R.color.window_background)
    window.statusBarColor = color
    window.navigationBarColor = color
    matchSystemBarIcons()
}

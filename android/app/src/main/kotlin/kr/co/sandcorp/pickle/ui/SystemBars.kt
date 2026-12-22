package kr.co.sandcorp.pickle.ui

import android.app.Activity
import android.content.res.Configuration
import androidx.core.view.WindowCompat

/** 상태 표시줄·탐색 막대의 아이콘을 배경 밝기에 맞춘다. 테마 속성에만 맡기지 않는다(#308). */
internal fun Activity.matchSystemBarIcons() {
    val light = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK != Configuration.UI_MODE_NIGHT_YES
    WindowCompat.getInsetsController(window, window.decorView).apply {
        isAppearanceLightStatusBars = light
        isAppearanceLightNavigationBars = light
    }
}

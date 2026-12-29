package app.pickleclone.ui

import java.util.Locale
import android.os.Build
import android.os.SystemClock
import androidx.compose.foundation.systemGestureExclusion
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect

internal actual fun deviceRegion(): String? = Locale.getDefault().country.takeIf { it.length == 2 }

internal actual fun regionCodes(): List<String> = Locale.getISOCountries().toList()

internal actual fun regionName(code: String): String = Locale("", code).getDisplayCountry(Locale.KOREAN).ifEmpty { code }

internal actual fun elapsedMillis(): Long = SystemClock.elapsedRealtime()

internal actual fun osName(): String = "Android ${Build.VERSION.RELEASE}"

internal actual fun Modifier.excludeSideGestures(edge: Float): Modifier =
    systemGestureExclusion { Rect(-edge, 0f, it.size.width + edge, it.size.height.toFloat()) }

package app.pickleclone.ui

import android.os.SystemClock
import androidx.compose.foundation.systemGestureExclusion
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect

internal actual fun elapsedMillis(): Long = SystemClock.elapsedRealtime()

internal actual fun Modifier.excludeSideGestures(edge: Float): Modifier =
    systemGestureExclusion { Rect(-edge, 0f, it.size.width + edge, it.size.height.toFloat()) }

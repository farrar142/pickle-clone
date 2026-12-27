package app.pickleclone.ui

import androidx.compose.ui.Modifier

/** 켜진 뒤로 흐른 시간(밀리초). 잠든 시간도 센다. */
internal expect fun elapsedMillis(): Long

/** 양옆 [edge] 픽셀까지 시스템의 뒤로 밀기를 받지 않는다. */
internal expect fun Modifier.excludeSideGestures(edge: Float): Modifier

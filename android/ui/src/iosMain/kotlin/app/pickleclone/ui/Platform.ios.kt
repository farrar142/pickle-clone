package app.pickleclone.ui

import androidx.compose.ui.Modifier
import platform.posix.CLOCK_MONOTONIC_RAW
import platform.posix.clock_gettime_nsec_np

internal actual fun elapsedMillis(): Long = (clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW.toUInt()) / 1_000_000u).toLong()

internal actual fun Modifier.excludeSideGestures(edge: Float): Modifier = this

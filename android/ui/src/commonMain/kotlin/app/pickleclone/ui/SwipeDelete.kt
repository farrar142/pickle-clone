package app.pickleclone.ui

import androidx.compose.runtime.staticCompositionLocalOf

internal expect val platformSwipeDelete: Boolean

/** 목록의 줄을 왼쪽으로 밀어 지우는가. 아이폰만 그렇게 한다. */
val LocalSwipeDelete = staticCompositionLocalOf { platformSwipeDelete }

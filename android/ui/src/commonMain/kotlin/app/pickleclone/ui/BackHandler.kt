package app.pickleclone.ui

import androidx.compose.runtime.Composable

/** 시스템 뒤로 가기. 아이폰에서는 화면 왼쪽 가장자리 쓸기다. */
@Composable
expect fun BackHandler(enabled: Boolean = true, onBack: () -> Unit)

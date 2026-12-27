package app.pickleclone.ui

import androidx.compose.runtime.Composable

/** 아이폰에는 앱을 뒤로 보내는 뒤로 가기가 없다. */
@Composable
actual fun rememberLeaveApp(): () -> Unit = {}

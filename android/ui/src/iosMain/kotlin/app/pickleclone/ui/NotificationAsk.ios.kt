package app.pickleclone.ui

import androidx.compose.runtime.Composable

/** 아이폰의 알림 권한은 #991 의 앱에서 채운다. */
@Composable
actual fun askingNotificationOnFirstSend(send: (String) -> Unit): (String) -> Unit = send

package app.pickleclone.ui

import androidx.compose.runtime.Composable

/** 원격 푸시가 없어 알림 권한을 묻지 않고 바로 보낸다. */
@Composable
actual fun askingNotificationOnFirstSend(send: (String) -> Unit): (String) -> Unit = send

@Composable
actual fun askingNotificationOnCall(): () -> Unit = {}

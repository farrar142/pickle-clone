package app.pickleclone.ui

import androidx.compose.runtime.Composable

/** 처음 말을 보낼 때 필요하면 알림 권한을 묻는 보내기. */
@Composable
expect fun askingNotificationOnFirstSend(send: (String) -> Unit): (String) -> Unit

/** 전화를 걸 때 알림 권한을 묻는 동작. 답을 기다리지 않는다. */
@Composable
expect fun askingNotificationOnCall(): () -> Unit

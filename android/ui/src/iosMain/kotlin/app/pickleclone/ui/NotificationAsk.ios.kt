package app.pickleclone.ui

import androidx.compose.runtime.Composable

@Composable
actual fun askingNotificationOnFirstSend(send: (String) -> Unit): (String) -> Unit = { text ->
    IosNotifications.ask()
    send(text)
}

@Composable
actual fun askingNotificationOnCall(): () -> Unit = { IosNotifications.ask() }

package app.pickleclone.ui.call

import androidx.compose.runtime.Composable

@Composable
internal actual fun SmsCodeListener(attempt: Int, onCode: (String) -> Unit) = Unit

package app.pickleclone.designsystem

import androidx.compose.runtime.Composable

@Composable
internal actual fun LayerBack(keyboard: Boolean, onBack: () -> Unit) = SystemBack(true, keyboard, onBack)

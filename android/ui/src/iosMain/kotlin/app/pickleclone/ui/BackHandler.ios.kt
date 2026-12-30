package app.pickleclone.ui

import androidx.compose.runtime.Composable
import app.pickleclone.designsystem.SystemBack

@Composable
actual fun BackHandler(enabled: Boolean, onBack: () -> Unit) = SystemBack(enabled, onBack = onBack)

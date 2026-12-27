package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext

@Composable
actual fun appName(): String {
    val context = LocalContext.current
    return context.applicationInfo.loadLabel(context.packageManager).toString()
}

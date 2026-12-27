package app.pickleclone.ui

import androidx.compose.runtime.Composable
import platform.Foundation.NSBundle

@Composable
actual fun appName(): String = NSBundle.mainBundle.objectForInfoDictionaryKey("CFBundleDisplayName") as? String ?: ""

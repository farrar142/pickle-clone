package app.pickleclone.ui

import androidx.compose.runtime.Composable
import platform.AudioToolbox.AudioServicesPlaySystemSound

/** 시스템 알림음 가운데 짧은 것. 시스템 소리는 무음 스위치를 따른다. */
private const val CHIME = 1057u

@Composable
internal actual fun rememberStartSound(): () -> Unit = { AudioServicesPlaySystemSound(CHIME) }

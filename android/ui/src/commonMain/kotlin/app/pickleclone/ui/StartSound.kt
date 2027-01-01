package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect

/** 시작 화면의 짧은 소리. 기기가 무음이면 나지 않는다. */
@Composable
internal expect fun rememberStartSound(): () -> Unit

private var played = false

/** 앱을 켜고 시작 화면을 처음 볼 때 한 번. */
@Composable
internal fun StartSound() {
    val play = rememberStartSound()
    LaunchedEffect(Unit) {
        if (!played) {
            played = true
            play()
        }
    }
}

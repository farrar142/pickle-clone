package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.UIKitViewController
import platform.AVFoundation.AVPlayer
import platform.AVFoundation.pause
import platform.AVFoundation.play
import platform.AVFoundation.rate
import platform.AVFoundation.defaultRate
import platform.AVFoundation.setDefaultRate
import platform.AVFoundation.setRate
import platform.AVKit.AVPlayerViewController
import platform.Foundation.NSURL

@Composable
internal actual fun VideoPlayer(path: String, speed: Float, onError: () -> Unit, modifier: Modifier) {
    val player = remember(path) { AVPlayer(uRL = NSURL.fileURLWithPath(path)) }
    LaunchedEffect(player, speed) {
        // 재생 단추로 다시 틀어도 같은 배속이다. 틀고 있으면 바로 바꾼다.
        player.defaultRate = speed
        if (player.rate != 0f) player.rate = speed
    }
    UIKitViewController(
        factory = {
            AVPlayerViewController().apply {
                this.player = player
                player.play()
            }
        },
        modifier = modifier,
        onRelease = { player.pause() },
    )
}

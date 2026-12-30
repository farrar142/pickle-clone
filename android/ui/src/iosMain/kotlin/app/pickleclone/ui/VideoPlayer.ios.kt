package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.UIKitViewController
import platform.AVFoundation.AVPlayer
import platform.AVFoundation.pause
import platform.AVFoundation.play
import platform.AVKit.AVPlayerViewController
import platform.Foundation.NSURL

@Composable
internal actual fun VideoPlayer(path: String, onError: () -> Unit, modifier: Modifier) {
    val player = remember(path) { AVPlayer(uRL = NSURL.fileURLWithPath(path)) }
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

package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.UIKitViewController
import platform.AVFoundation.AVPlayer
import platform.AVFoundation.AVPlayerItemStatusFailed
import platform.AVFoundation.AVPlayerItemStatusUnknown
import platform.AVFoundation.currentItem
import platform.AVFoundation.pause
import platform.AVFoundation.play
import platform.AVFoundation.rate
import platform.AVFoundation.defaultRate
import platform.AVFoundation.setDefaultRate
import platform.AVFoundation.setRate
import platform.AVKit.AVPlayerViewController
import platform.Foundation.NSURL
import kotlinx.coroutines.delay

@Composable
internal actual fun VideoPlayer(path: String, speed: Float, onError: () -> Unit, modifier: Modifier) {
    val player = remember(path) { AVPlayer(uRL = NSURL.fileURLWithPath(path)) }
    LaunchedEffect(player, speed) {
        // 재생 단추로 다시 틀어도 같은 배속이다. 틀고 있으면 바로 바꾼다.
        player.defaultRate = speed
        if (player.rate != 0f) player.rate = speed
    }
    LaunchedEffect(player) {
        // 상태가 정해질 때까지 본다. 못 트는 파일이면 알린다.
        while (player.currentItem?.status == AVPlayerItemStatusUnknown) delay(200)
        if (player.currentItem?.status == AVPlayerItemStatusFailed) onError()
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

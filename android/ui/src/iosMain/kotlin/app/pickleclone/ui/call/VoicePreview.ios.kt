@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)

package app.pickleclone.ui.call

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.delay
import platform.AVFAudio.AVAudioPlayer
import platform.AVFAudio.AVAudioSession
import platform.AVFAudio.AVAudioSessionCategoryPlayback
import platform.AVFAudio.setActive
import platform.Foundation.NSData
import platform.Foundation.create

@Composable
internal actual fun rememberDeviceSamplePlayer(): SamplePlayer = remember {
    object : SamplePlayer {
        override suspend fun play(wav: ByteArray) {
            val data = wav.usePinned { NSData.create(bytes = it.addressOf(0), length = wav.size.toULong()) }
            // 무음 스위치에서도 들린다.
            AVAudioSession.sharedInstance().setCategory(AVAudioSessionCategoryPlayback, null)
            AVAudioSession.sharedInstance().setActive(true, null)
            val player = AVAudioPlayer(data = data, error = null)
            check(player.play()) { "AVAudioPlayer 가 틀지 못한다" }
            try {
                delay((player.duration * 1000).toLong())
            } finally {
                player.stop()
            }
        }
    }
}

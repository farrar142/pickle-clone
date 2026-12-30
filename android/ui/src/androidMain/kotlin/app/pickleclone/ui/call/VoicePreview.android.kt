package app.pickleclone.ui.call

import android.media.MediaDataSource
import android.media.MediaPlayer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine

private class Bytes(private val data: ByteArray) : MediaDataSource() {
    override fun getSize(): Long = data.size.toLong()

    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
        if (position >= data.size) return -1
        val count = minOf(size, data.size - position.toInt())
        data.copyInto(buffer, offset, position.toInt(), position.toInt() + count)
        return count
    }

    override fun close() = Unit
}

@Composable
internal actual fun rememberDeviceSamplePlayer(): SamplePlayer = remember {
    object : SamplePlayer {
        override suspend fun play(wav: ByteArray) {
            val player = MediaPlayer()
            try {
                suspendCancellableCoroutine { done ->
                    player.setOnCompletionListener { done.resume(Unit) }
                    player.setOnErrorListener { _, what, _ ->
                        done.resumeWithException(IllegalStateException("MediaPlayer $what"))
                        true
                    }
                    player.setOnPreparedListener { it.start() }
                    player.setDataSource(Bytes(wav))
                    player.prepareAsync()
                }
            } finally {
                player.release()
            }
        }
    }
}

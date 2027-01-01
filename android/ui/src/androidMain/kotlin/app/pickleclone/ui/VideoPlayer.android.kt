package app.pickleclone.ui

import android.view.Gravity
import android.widget.FrameLayout
import android.widget.MediaController
import android.widget.VideoView
import android.media.MediaPlayer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView

@Composable
internal actual fun VideoPlayer(path: String, speed: Float, onError: () -> Unit, modifier: Modifier) {
    val rate = rememberUpdatedState(speed)
    var player by remember(path) { mutableStateOf<MediaPlayer?>(null) }
    LaunchedEffect(player, speed) { player?.setSpeed(speed) }
    AndroidView(
        factory = { context ->
            FrameLayout(context).apply {
                val video = VideoView(context)
                video.setMediaController(MediaController(context).also { it.setAnchorView(video) })
                video.setOnPreparedListener {
                    video.start()
                    it.setSpeed(rate.value)
                    player = it
                }
                video.setOnErrorListener { _, _, _ ->
                    onError()
                    true
                }
                video.setVideoPath(path)
                addView(video, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT, Gravity.CENTER))
            }
        },
        modifier = modifier,
        onRelease = { (it.getChildAt(0) as VideoView).stopPlayback() },
    )
}

/** 멈춰 있을 때 배속을 바꿔도 다시 틀지 않는다. */
private fun MediaPlayer.setSpeed(speed: Float) {
    runCatching {
        val playing = isPlaying
        playbackParams = playbackParams.setSpeed(speed)
        if (!playing) pause()
    }
}

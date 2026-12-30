package app.pickleclone.ui

import android.view.Gravity
import android.widget.FrameLayout
import android.widget.MediaController
import android.widget.VideoView
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView

@Composable
internal actual fun VideoPlayer(path: String, onError: () -> Unit, modifier: Modifier) {
    AndroidView(
        factory = { context ->
            FrameLayout(context).apply {
                val video = VideoView(context)
                video.setMediaController(MediaController(context).also { it.setAnchorView(video) })
                video.setOnPreparedListener { video.start() }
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

package app.pickleclone.ui

import android.content.Context
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext

private const val VOLUME = 50
private const val LENGTH_MILLIS = 200

@Composable
internal actual fun rememberStartSound(): () -> Unit {
    val context = LocalContext.current
    return {
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        // 무음·진동이면 내지 않는다.
        if (audio?.ringerMode == AudioManager.RINGER_MODE_NORMAL) {
            runCatching {
                val tone = ToneGenerator(AudioManager.STREAM_NOTIFICATION, VOLUME)
                tone.startTone(ToneGenerator.TONE_PROP_ACK, LENGTH_MILLIS)
                Handler(Looper.getMainLooper()).postDelayed({ tone.release() }, LENGTH_MILLIS * 2L)
            }
        }
    }
}

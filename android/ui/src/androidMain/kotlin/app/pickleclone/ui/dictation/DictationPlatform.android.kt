package app.pickleclone.ui.dictation

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import app.pickleclone.protocol.DeviceSpeech
import app.pickleclone.protocol.MAX_DICTATION_SECONDS
import app.pickleclone.protocol.PcmRecorder
import app.pickleclone.protocol.SpeechError
import app.pickleclone.protocol.SpeechListener
import app.pickleclone.protocol.pcmLevel
import java.io.ByteArrayOutputStream

@Composable
internal actual fun rememberDictationPlatform(): DictationPlatform {
    val context = LocalContext.current.applicationContext
    return remember(context) {
        object : DictationPlatform {
            override val recorder = AudioRecordRecorder()
            override val speech = AndroidSpeech(context)

            override fun watchInterruptions(onInterrupted: () -> Unit): () -> Unit = watchFocus(context, onInterrupted)
        }
    }
}

/** 마이크를 쓰는 동안 오디오 포커스를 잡는다. 전화벨·다른 녹음이 가져가면 알린다. */
private fun watchFocus(context: Context, onLost: () -> Unit): () -> Unit {
    val audio = context.getSystemService(AudioManager::class.java)
    val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
        .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        .setOnAudioFocusChangeListener({
            // 음성 인식기도 포커스를 잠깐 가져간다. 전화벨·통화는 모드가 바뀐다.
            if (it < 0 && audio.mode != AudioManager.MODE_NORMAL) onLost()
        }, Handler(Looper.getMainLooper()))
        .build()
    audio.requestAudioFocus(request)
    return { audio.abandonAudioFocusRequest(request) }
}

private const val RATE = 16_000

/** 최대 길이만큼만 담는다. */
private const val MAX_BYTES = RATE * 2 * MAX_DICTATION_SECONDS

private class AudioRecordRecorder : PcmRecorder {
    private class Take(val record: AudioRecord) {
        @Volatile var running = true
        val sound = ByteArrayOutputStream()
        lateinit var thread: Thread
    }

    private var take: Take? = null

    /** 권한은 부르는 화면이 먼저 받는다. */
    @SuppressLint("MissingPermission")
    override fun start(onLevel: (Float) -> Unit, onChunk: (ByteArray) -> Unit): Boolean {
        cancel()
        val chunk = RATE * 2 / 10
        val buffer = maxOf(AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT), chunk * 2)
        val record = runCatching {
            AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, buffer)
        }.getOrNull() ?: return false
        if (record.state != AudioRecord.STATE_INITIALIZED || runCatching { record.startRecording() }.isFailure ||
            record.recordingState != AudioRecord.RECORDSTATE_RECORDING
        ) {
            record.release()
            return false
        }
        val now = Take(record)
        now.thread = Thread {
            val part = ByteArray(chunk)
            while (now.running && now.sound.size() < MAX_BYTES) {
                val read = record.read(part, 0, part.size)
                if (read <= 0) break
                val kept = minOf(read, MAX_BYTES - now.sound.size())
                now.sound.write(part, 0, kept)
                onChunk(part.copyOf(kept))
                onLevel(pcmLevel(part, read))
            }
        }.also { it.start() }
        take = now
        return true
    }

    override fun stop(): ByteArray {
        val now = take ?: return ByteArray(0)
        take = null
        now.running = false
        now.thread.join()
        runCatching { now.record.stop() }
        now.record.release()
        return now.sound.toByteArray()
    }

    override fun cancel() {
        stop()
    }
}

private class AndroidSpeech(private val context: Context) : DeviceSpeech {
    private val main = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null

    /** 기기 안 인식이 이 언어를 못 하면 시스템 인식기를 쓴다. */
    private var onDeviceFailed = false

    override val available: Boolean get() = SpeechRecognizer.isRecognitionAvailable(context) || onDevice()

    private fun onDevice(): Boolean =
        !onDeviceFailed && Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(context)

    override fun start(lang: String, listener: SpeechListener) {
        cancel()
        val useOnDevice = onDevice()
        val next = if (useOnDevice && Build.VERSION.SDK_INT >= 31) {
            SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        } else {
            SpeechRecognizer.createSpeechRecognizer(context)
        }
        recognizer = next
        next.setRecognitionListener(object : RecognitionListener {
            /** 바꾼 뒤에 온 콜백은 버리고, 인식기를 다시 만드는 일은 콜백 밖에서 한다. */
            private fun later(block: () -> Unit) {
                main.post { if (recognizer === next) block() }
            }

            override fun onPartialResults(partialResults: Bundle?) {
                val text = partialResults.text()
                if (text.isNotEmpty()) later { listener.onPartial(text) }
            }

            override fun onResults(results: Bundle?) = later { listener.onResult(results.text()) }

            override fun onRmsChanged(rmsdB: Float) = later { listener.onLevel(((rmsdB + 2) / 12).coerceIn(0f, 1f)) }

            override fun onError(error: Int) = later {
                when {
                    error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> listener.onError(SpeechError.NoSpeech)
                    // ERROR_LANGUAGE_NOT_SUPPORTED(12)·ERROR_LANGUAGE_UNAVAILABLE(13)
                    useOnDevice && (error == 12 || error == 13) && SpeechRecognizer.isRecognitionAvailable(context) -> {
                        onDeviceFailed = true
                        start(lang, listener)
                    }
                    else -> listener.onError(SpeechError.Unavailable)
                }
            }

            override fun onReadyForSpeech(params: Bundle?) = Unit

            override fun onBeginningOfSpeech() = Unit

            override fun onBufferReceived(buffer: ByteArray?) = Unit

            override fun onEndOfSpeech() = Unit

            override fun onEvent(eventType: Int, params: Bundle?) = Unit
        })
        next.startListening(
            Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, if (lang == "zh") "zh-TW" else lang)
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName),
        )
    }

    override fun stop() {
        recognizer?.stopListening()
    }

    override fun cancel() {
        recognizer?.destroy()
        recognizer = null
    }

    private fun Bundle?.text(): String = this?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
}

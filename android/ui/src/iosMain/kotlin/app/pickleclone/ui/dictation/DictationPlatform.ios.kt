@file:OptIn(ExperimentalForeignApi::class)

package app.pickleclone.ui.dictation

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import app.pickleclone.protocol.DeviceSpeech
import app.pickleclone.protocol.MAX_DICTATION_SECONDS
import app.pickleclone.protocol.PcmRecorder
import app.pickleclone.protocol.Resampler
import app.pickleclone.protocol.SpeechError
import app.pickleclone.protocol.SpeechListener
import app.pickleclone.protocol.pcmLevel
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.get
import platform.AVFAudio.AVAudioEngine
import platform.AVFAudio.AVAudioPCMBuffer
import platform.AVFAudio.AVAudioSession
import platform.AVFAudio.AVAudioSessionCategoryRecord
import platform.AVFAudio.AVAudioSessionInterruptionNotification
import platform.AVFAudio.AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation
import platform.AVFAudio.setActive
import platform.Foundation.NSLocale
import platform.Foundation.NSLock
import platform.Foundation.NSNotificationCenter
import platform.Foundation.NSOperationQueue
import platform.Speech.SFSpeechAudioBufferRecognitionRequest
import platform.Speech.SFSpeechRecognitionTask
import platform.Speech.SFSpeechRecognizer
import platform.Speech.SFSpeechRecognizerAuthorizationStatus
import platform.darwin.dispatch_async
import platform.darwin.dispatch_get_main_queue

@Composable
internal actual fun rememberDictationPlatform(): DictationPlatform = remember {
    object : DictationPlatform {
        override val recorder = EngineRecorder()
        override val speech = IosSpeech()

        override fun watchInterruptions(onInterrupted: () -> Unit): () -> Unit {
            val observer = NSNotificationCenter.defaultCenter.addObserverForName(
                AVAudioSessionInterruptionNotification,
                null,
                NSOperationQueue.mainQueue,
            ) { _ -> onInterrupted() }
            return { NSNotificationCenter.defaultCenter.removeObserver(observer) }
        }
    }
}

/** 마이크 입력 하나. [onBuffer] 는 오디오 스레드에서 온다. */
private class Microphone {
    private var engine: AVAudioEngine? = null

    fun open(onBuffer: (AVAudioPCMBuffer, Double) -> Unit): Boolean {
        close()
        val session = AVAudioSession.sharedInstance()
        if (!session.setCategory(AVAudioSessionCategoryRecord, null) || !session.setActive(true, null)) return false
        val next = AVAudioEngine()
        val input = next.inputNode
        val format = input.outputFormatForBus(0u)
        val rate = format.sampleRate
        // 마이크가 없으면 표본율이 0 이고 탭을 걸면 앱이 죽는다.
        if (rate <= 0.0) return false
        input.installTapOnBus(0u, 4_096u, format) { buffer, _ -> if (buffer != null) onBuffer(buffer, rate) }
        engine = next
        next.prepare()
        if (!next.startAndReturnError(null)) {
            close()
            return false
        }
        return true
    }

    fun close() {
        val now = engine ?: return
        engine = null
        now.inputNode.removeTapOnBus(0u)
        now.stop()
        AVAudioSession.sharedInstance().setActive(false, AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation, null)
    }
}

/** 첫 채널의 표본을 PCM16 16kHz 로. */
private fun AVAudioPCMBuffer.pcm(resampler: Resampler): ByteArray {
    val channel = floatChannelData?.get(0) ?: return ByteArray(0)
    return resampler.add(FloatArray(frameLength.toInt()) { channel[it] })
}

private const val MAX_BYTES = 16_000 * 2 * MAX_DICTATION_SECONDS

private class EngineRecorder : PcmRecorder {
    private val microphone = Microphone()
    private val lock = NSLock()
    private var chunks = mutableListOf<ByteArray>()
    private var size = 0

    override fun start(onLevel: (Float) -> Unit, onChunk: (ByteArray) -> Unit): Boolean {
        cancel()
        var resampler: Resampler? = null
        return microphone.open { buffer, rate ->
            val pcm = buffer.pcm(resampler ?: Resampler(rate).also { resampler = it })
            lock.lock()
            if (size + pcm.size <= MAX_BYTES) {
                chunks.add(pcm)
                size += pcm.size
            }
            lock.unlock()
            onChunk(pcm)
            onLevel(pcmLevel(pcm))
        }
    }

    override fun stop(): ByteArray {
        microphone.close()
        lock.lock()
        val out = ByteArray(size)
        var at = 0
        for (chunk in chunks) {
            chunk.copyInto(out, at)
            at += chunk.size
        }
        chunks = mutableListOf()
        size = 0
        lock.unlock()
        return out
    }

    override fun cancel() {
        stop()
    }
}

private class IosSpeech : DeviceSpeech {
    private val microphone = Microphone()
    private var request: SFSpeechAudioBufferRecognitionRequest? = null
    private var task: SFSpeechRecognitionTask? = null

    /** 지금 듣기의 번호. 버린 뒤에 온 콜백을 거른다. */
    private var turn = 0

    override val available: Boolean
        get() = SFSpeechRecognizer.authorizationStatus() != SFSpeechRecognizerAuthorizationStatus.SFSpeechRecognizerAuthorizationStatusDenied &&
            SFSpeechRecognizer.authorizationStatus() != SFSpeechRecognizerAuthorizationStatus.SFSpeechRecognizerAuthorizationStatusRestricted

    override fun start(lang: String, listener: SpeechListener) {
        cancel()
        val id = turn
        SFSpeechRecognizer.requestAuthorization { status ->
            dispatch_async(dispatch_get_main_queue()) {
                if (id != turn) return@dispatch_async
                if (status == SFSpeechRecognizerAuthorizationStatus.SFSpeechRecognizerAuthorizationStatusAuthorized) {
                    listen(id, lang, listener)
                } else {
                    listener.onError(SpeechError.Unavailable)
                }
            }
        }
    }

    private fun listen(id: Int, lang: String, listener: SpeechListener) {
        // 모르는 언어면 만들지 못한다.
        val recognizer = runCatching { SFSpeechRecognizer(NSLocale(localeIdentifier = if (lang == "zh") "zh-TW" else lang)) }.getOrNull()
        if (recognizer == null || !recognizer.isAvailable()) {
            listener.onError(SpeechError.Unavailable)
            return
        }
        val next = SFSpeechAudioBufferRecognitionRequest()
        next.shouldReportPartialResults = true
        if (recognizer.supportsOnDeviceRecognition) next.requiresOnDeviceRecognition = true
        request = next
        var heard = ""
        task = recognizer.recognitionTaskWithRequest(next) { result, error ->
            val text = result?.bestTranscription?.formattedString
            val final = result?.isFinal() == true
            val failed = error != null
            dispatch_async(dispatch_get_main_queue()) {
                if (id != turn) return@dispatch_async
                if (text != null) heard = text
                // 말이 없으면 오류로 끝난다. 알아들은 것이 있으면 그것이 결과다.
                when {
                    final -> listener.onResult(heard)
                    failed -> if (heard.isEmpty()) listener.onError(SpeechError.NoSpeech) else listener.onResult(heard)
                    else -> listener.onPartial(heard)
                }
            }
        }
        val opened = microphone.open { buffer, rate ->
            next.appendAudioPCMBuffer(buffer)
            val level = pcmLevel(buffer.pcm(Resampler(rate)))
            dispatch_async(dispatch_get_main_queue()) { if (id == turn) listener.onLevel(level) }
        }
        if (!opened) listener.onError(SpeechError.Unavailable)
    }

    override fun stop() {
        microphone.close()
        request?.endAudio()
    }

    override fun cancel() {
        turn++
        microphone.close()
        task?.cancel()
        task = null
        request = null
    }
}

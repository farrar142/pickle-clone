package app.pickleclone.call

import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import platform.AVFAudio.AVAudioApplication
import platform.AVFAudio.AVAudioApplicationRecordPermissionDenied
import platform.AVFAudio.AVAudioApplicationRecordPermissionGranted

/** 마이크 권한. `NSMicrophoneUsageDescription` 이 있는 앱에서 쓴다. */
object MicrophonePermission {
    fun isGranted(): Boolean = AVAudioApplication.sharedInstance.recordPermission == AVAudioApplicationRecordPermissionGranted

    /** 거절한 뒤에는 시스템이 다시 묻지 않는다. */
    fun isBlocked(): Boolean = AVAudioApplication.sharedInstance.recordPermission == AVAudioApplicationRecordPermissionDenied

    suspend fun request(): Boolean = suspendCancellableCoroutine { continuation ->
        AVAudioApplication.requestRecordPermissionWithCompletionHandler { if (continuation.isActive) continuation.resume(it) }
    }
}

/** 아이폰의 [CallTransport]. [engine] 은 Swift 의 LiveKit 구현이다. */
fun iosCallTransport(engine: CallEngine, openMic: Boolean = true): CallTransport =
    EngineCallTransport(engine, openMic, MicrophonePermission::isGranted)

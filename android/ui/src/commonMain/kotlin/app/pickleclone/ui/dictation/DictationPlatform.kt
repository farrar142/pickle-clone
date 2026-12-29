package app.pickleclone.ui.dictation

import androidx.compose.runtime.Composable
import app.pickleclone.protocol.DeviceSpeech
import app.pickleclone.protocol.PcmRecorder

internal interface DictationPlatform {
    val recorder: PcmRecorder
    val speech: DeviceSpeech

    /** 전화 같은 것이 마이크를 가져가면 [onInterrupted] 를 부른다. 돌려주는 함수로 그만 본다. */
    fun watchInterruptions(onInterrupted: () -> Unit): () -> Unit
}

@Composable
internal expect fun rememberDictationPlatform(): DictationPlatform

package app.pickleclone.call

import android.content.Context
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import com.twilio.audioswitch.AudioDevice
import io.livekit.android.AudioOptions
import io.livekit.android.LiveKit
import io.livekit.android.LiveKitOverrides
import io.livekit.android.audio.AudioSwitchHandler
import io.livekit.android.events.RoomEvent
import io.livekit.android.events.collect
import io.livekit.android.room.Room
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/** LiveKit 방 하나. 오디오 포커스와 기기 전환은 SDK 의 [AudioSwitchHandler] 가 맡는다. */
class LiveKitCallTransport(
    context: Context,
    /** 연습 전화는 끈 채로 들어가고 「직접 말하기」에서 [setMuted] 로 켠다. */
    private val openMic: Boolean = true,
) : CallTransport {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var onEvent: (TransportEvent) -> Unit = {}
    private var closed = false
    private var speaker = false

    private val audio = AudioSwitchHandler(context.applicationContext).apply {
        // 처음에는 귀 쪽 스피커.
        preferredDeviceList = listOf(
            AudioDevice.BluetoothHeadset::class.java,
            AudioDevice.WiredHeadset::class.java,
            AudioDevice.Earpiece::class.java,
            AudioDevice.Speakerphone::class.java,
        )
        onAudioFocusChangeListener = AudioManager.OnAudioFocusChangeListener { change ->
            if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) onEvent(TransportEvent.FocusLost)
        }
    }

    // 녹음 스레드는 마이크를 실제로 올릴 때 WebRTC 가 띄운다(미리 띄우기 끔, livekit/libwebrtc#358).
    private val room: Room = LiveKit.create(
        context.applicationContext,
        overrides = LiveKitOverrides(audioOptions = AudioOptions(audioHandler = audio, disableAudioPrewarming = true)),
    )

    override suspend fun connect(url: String, token: String, onEvent: (TransportEvent) -> Unit) {
        this.onEvent = onEvent
        // 기기 목록은 소리가 시작된 뒤에 생긴다: 연결 중에 누른 스피커를 그때 맞춘다.
        audio.registerAudioDeviceChangeListener { _, _ -> if (speaker && !closed) selectSpeaker() }
        scope.launch {
            room.events.collect { event ->
                when (event) {
                    is RoomEvent.ParticipantConnected -> onEvent(TransportEvent.AgentJoined)
                    is RoomEvent.Reconnecting -> onEvent(TransportEvent.Reconnecting)
                    is RoomEvent.Reconnected -> onEvent(TransportEvent.Reconnected)
                    is RoomEvent.Disconnected -> onEvent(TransportEvent.Disconnected)
                    else -> Unit
                }
            }
        }
        room.connect(url, token)
        if (closed) return
        if (openMic) room.localParticipant.setMicrophoneEnabled(true)
        if (room.remoteParticipants.isNotEmpty()) onEvent(TransportEvent.AgentJoined)
    }

    override suspend fun setMuted(muted: Boolean) {
        if (!closed) room.localParticipant.setMicrophoneEnabled(!muted)
    }

    override fun setSpeaker(on: Boolean) {
        speaker = on
        // 끄면 고른 것을 풀어 선호 순서(헤드셋·귀 쪽)로 돌아간다.
        if (on) selectSpeaker() else audio.selectDevice(null)
    }

    private fun selectSpeaker() {
        val device = audio.availableAudioDevices.firstOrNull { it is AudioDevice.Speakerphone } ?: return
        if (audio.selectedAudioDevice != device) audio.selectDevice(device)
    }

    override fun close() {
        if (closed) return
        closed = true
        onEvent = {}
        scope.cancel()
        room.disconnect()
        // 연결 닫기는 다른 스레드에서 끝날 수 있고 이를 알리는 공개 사건이 없어, release 는 뒤로 미룬다.
        Handler(Looper.getMainLooper()).postDelayed({ room.release() }, RELEASE_DELAY_MS)
    }

    private companion object {
        const val RELEASE_DELAY_MS = 2_000L
    }
}

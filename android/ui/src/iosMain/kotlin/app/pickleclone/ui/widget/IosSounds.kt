@file:OptIn(ExperimentalForeignApi::class, BetaInteropApi::class, kotlinx.cinterop.UnsafeNumber::class)

package app.pickleclone.ui.widget

import kotlinx.cinterop.BetaInteropApi
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.convert
import kotlinx.cinterop.usePinned
import platform.AVFAudio.AVAudioPlayer
import platform.AVFAudio.AVAudioSession
import platform.AVFAudio.AVAudioSessionCategoryOptionMixWithOthers
import platform.AVFAudio.AVAudioSessionCategoryPlayback
import platform.AVFAudio.AVAudioSessionInterruptionNotification
import platform.AVFAudio.AVAudioSessionInterruptionTypeBegan
import platform.AVFAudio.AVAudioSessionInterruptionTypeKey
import platform.AVFAudio.AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation
import platform.AVFAudio.setActive
import platform.Foundation.NSData
import platform.Foundation.NSNotificationCenter
import platform.Foundation.NSNumber
import platform.Foundation.NSOperationQueue
import platform.Foundation.NSTimer
import platform.Foundation.create

/** 앱 프로세스에서 트는 위젯의 소리. `UIBackgroundModes` 의 audio 로 화면이 꺼져도 이어진다. */
class IosSoundOutput : SoundOutput {
    private val players = mutableMapOf<SoundTrack, AVAudioPlayer>()
    private var chime: AVAudioPlayer? = null
    private var timer: NSTimer? = null
    private val made = mutableMapOf<SoundTrack, NSData>()

    /** 전화 같은 것이 끊으면 부른다. */
    var onInterrupted: () -> Unit = {}

    init {
        NSNotificationCenter.defaultCenter.addObserverForName(AVAudioSessionInterruptionNotification, null, NSOperationQueue.mainQueue) { note ->
            val type = note?.userInfo?.get(AVAudioSessionInterruptionTypeKey) as? NSNumber
            if (players.isNotEmpty() && type?.unsignedIntegerValue?.toLong() == AVAudioSessionInterruptionTypeBegan.toLong()) onInterrupted()
        }
    }

    override fun play(track: SoundTrack, volume: Float) {
        val player = players[track] ?: run {
            // 소리 없이 기다리는 동안은 다른 앱의 음악을 끊지 않는다.
            if (track == SoundTrack.Silence) release()
            activate(mix = track == SoundTrack.Silence)
            val new = AVAudioPlayer(data = made.getOrPut(track) { synthesize(track).toData() }, error = null)
            new.numberOfLoops = -1
            new.play()
            players[track] = new
            new
        }
        player.volume = volume
    }

    override fun stop(track: SoundTrack) {
        players.remove(track)?.stop()
    }

    override fun chime(volume: Float) {
        // 끝에 울리는 종이 다른 앱의 음악을 끊지 않는다.
        activate(mix = true)
        NSTimer.scheduledTimerWithTimeInterval(2.5, repeats = false) { _ -> if (players.isEmpty()) release() }
        chime = AVAudioPlayer(data = synthesizeChime().toData(), error = null).also {
            it.volume = volume
            it.play()
        }
    }

    private var calling = false

    override fun inCall(on: Boolean) {
        calling = on
    }

    override fun release() {
        if (calling) return
        // 끊겼던 다른 앱이 이어 튼다.
        AVAudioSession.sharedInstance().setActive(false, AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation, null)
    }

    override fun after(millis: Long?, block: () -> Unit) {
        timer?.invalidate()
        timer = millis?.let { NSTimer.scheduledTimerWithTimeInterval(it / 1000.0, repeats = false) { _ -> block() } }
    }

    private fun activate(mix: Boolean) {
        if (calling) return
        val session = AVAudioSession.sharedInstance()
        session.setCategory(AVAudioSessionCategoryPlayback, if (mix) AVAudioSessionCategoryOptionMixWithOthers else 0u, null)
        session.setActive(true, null)
    }

    private fun ByteArray.toData(): NSData = usePinned { NSData.create(bytes = it.addressOf(0), length = size.convert()) }
}

package app.pickleclone.ui.widget

/** 위젯에서 다루는 소리(명세 21 §16.32). 음원은 [synthesize] 가 만든다. */
enum class SoundTrack { Music, Rain, Waves, Silence }

enum class SoundAction(val key: String) {
    Music("music"), Ambient("sound"), VolumeDown("volume_down"), VolumeUp("volume_up"), Timer("timer"), Stop("stop");

    companion object {
        fun of(key: String?): SoundAction? = entries.firstOrNull { it.key == key }
    }
}

const val SOUND_VOLUME_MAX = 5
val SOUND_TIMERS = listOf(0, 15, 30, 60)

data class SoundState(
    val music: Boolean = false,
    /** 빗소리·파도 중 하나거나 없다. */
    val ambient: SoundTrack? = null,
    val volume: Int = 3,
    val timerMinutes: Int = 0,
    /** 타이머가 끝나는 때(epoch ms). 없으면 0. */
    val timerEndsAt: Long = 0,
) {
    val active: Boolean get() = music || ambient != null || timerMinutes > 0

    fun after(action: SoundAction, now: Long): SoundState = when (action) {
        SoundAction.Music -> copy(music = !music)
        SoundAction.Ambient -> copy(ambient = when (ambient) { null -> SoundTrack.Rain; SoundTrack.Rain -> SoundTrack.Waves; else -> null })
        SoundAction.VolumeDown -> copy(volume = (volume - 1).coerceAtLeast(1))
        SoundAction.VolumeUp -> copy(volume = (volume + 1).coerceAtMost(SOUND_VOLUME_MAX))
        SoundAction.Timer -> {
            val next = SOUND_TIMERS[(SOUND_TIMERS.indexOf(timerMinutes) + 1) % SOUND_TIMERS.size]
            copy(timerMinutes = next, timerEndsAt = if (next == 0) 0 else now + next * 60_000L)
        }
        SoundAction.Stop -> stopped()
    }

    /** 아무것도 틀지 않는다. 음량은 남는다. */
    fun stopped(): SoundState = SoundState(volume = volume)

    fun toValues(): Map<String, String> = mapOf(
        "music" to if (music) "1" else "0",
        "ambient" to (ambient?.name?.lowercase() ?: ""),
        "volume" to volume.toString(),
        "timer" to timerMinutes.toString(),
        "timerEndsAt" to timerEndsAt.toString(),
    )

    companion object {
        fun fromValues(values: Map<String, String>) = SoundState(
            music = values["music"] == "1",
            ambient = SoundTrack.entries.firstOrNull { it.name.lowercase() == values["ambient"] },
            volume = values["volume"]?.toIntOrNull()?.coerceIn(1, SOUND_VOLUME_MAX) ?: 3,
            timerMinutes = values["timer"]?.toIntOrNull() ?: 0,
            timerEndsAt = values["timerEndsAt"]?.toLongOrNull() ?: 0,
        )
    }
}

/** 플랫폼의 재생기. */
interface SoundOutput {
    /** 되풀이해 튼다. 이미 틀고 있으면 크기만 바꾼다. */
    fun play(track: SoundTrack, volume: Float)

    fun stop(track: SoundTrack)

    /** 타이머가 끝났다. 한 번 울린다. */
    fun chime(volume: Float)

    /** 틀 것이 없다. 다른 앱이 이어 틀 수 있게 오디오를 놓는다. */
    fun release()

    /** 통화 중에는 [release] 와 틀기가 소리 세션을 바꾸지 않는다. */
    fun inCall(on: Boolean) {}

    /** [millis] 뒤에 [block] 을 부른다. 새로 부르면 앞의 것은 버리고, null 이면 버리기만 한다. */
    fun after(millis: Long?, block: () -> Unit)
}

/**
 * 누른 것을 상태로 바꾸고 [output] 을 거기에 맞춘다. [save] 는 위젯이 읽는 곳에 적고 다시 그리게 한다.
 * 누른 것은 위젯에 보이던 상태에 적용한다. 그사이 프로세스가 새로 떴어도 남은 것을 이어 튼다.
 */
class SoundController(
    private val output: SoundOutput,
    private val now: () -> Long,
    private val load: () -> SoundState,
    private val save: (SoundState) -> Unit,
    private val ended: () -> Unit = {},
) {
    val state: SoundState get() = load()

    /** 이 프로세스가 튼 적이 없는데 틀고 있다고 적혀 있으면 지운다. */
    fun sync() {
        val state = load()
        if (!applied && state.active) save(state.stopped())
    }

    fun handle(action: SoundAction) {
        val now = now()
        val shown = load().let { if (it.timerMinutes > 0 && it.timerEndsAt <= now) it.copy(timerMinutes = 0, timerEndsAt = 0) else it }
        val next = shown.after(action, now).let { if (inCall) it.copy(music = false, ambient = null) else it }
        save(next)
        apply(next)
    }

    fun stop() = handle(SoundAction.Stop)

    /** 전화처럼 다른 소리가 끼어들었다. 타이머는 둔다. */
    fun silence() {
        val state = load()
        if (!state.music && state.ambient == null) return
        val next = state.copy(music = false, ambient = null)
        save(next)
        apply(next)
    }

    /** 통화를 시작하기 앞서 부른다. 트는 것은 멈추고 타이머는 둔다. */
    fun callStarted() {
        if (inCall) return
        val state = load()
        if (state.music || state.ambient != null) save(state.copy(music = false, ambient = null))
        SoundTrack.entries.forEach(output::stop)
        if (state.active) output.release()
        inCall = true
        output.inCall(true)
    }

    fun callEnded() {
        if (!inCall) return
        inCall = false
        output.inCall(false)
        val state = load()
        if (state.timerMinutes > 0) apply(state)
    }

    private var inCall = false
    private var applied = false

    private fun apply(state: SoundState) {
        applied = true
        val volume = state.volume.toFloat() / SOUND_VOLUME_MAX
        val playing = listOfNotNull(SoundTrack.Music.takeIf { state.music }, state.ambient)
        // 타이머만 켜 두면 소리 없는 것을 틀어 둔다. 그래야 화면이 꺼져도 끝날 때 울린다.
        val wanted = if (playing.isEmpty() && state.timerMinutes > 0) listOf(SoundTrack.Silence) else playing
        // 통화 중에는 타이머만 잰다.
        if (!inCall) {
            SoundTrack.entries.forEach { if (it !in wanted) output.stop(it) }
            wanted.forEach { output.play(it, volume) }
            if (wanted.isEmpty()) output.release()
        }
        val left = if (state.timerMinutes > 0) (state.timerEndsAt - now()).coerceAtLeast(0) else null
        output.after(left) {
            val done = load().stopped()
            save(done)
            SoundTrack.entries.forEach(output::stop)
            output.chime(done.volume.toFloat() / SOUND_VOLUME_MAX)
            ended()
        }
    }
}

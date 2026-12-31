package app.pickleclone.ui.widget

import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.sin
import kotlin.random.Random

private const val RATE = 22_050

/** 직접 만든 음원. 16비트 모노 WAV 이고 끝과 처음이 이어진다. */
fun synthesize(track: SoundTrack): ByteArray = wav(
    when (track) {
        SoundTrack.Music -> music()
        SoundTrack.Rain -> rain()
        SoundTrack.Waves -> waves()
        SoundTrack.Silence -> FloatArray(RATE)
    },
)

/** 타이머 끝의 종소리. */
fun synthesizeChime(): ByteArray = wav(
    FloatArray(RATE * 2) { i ->
        val t = i.toFloat() / RATE
        0.4f * exp(-3f * t) * (tone(880f, t) + 0.5f * tone(1318.5f, t))
    },
)

private fun tone(hertz: Float, t: Float) = sin(2 * PI.toFloat() * hertz * t)

/** C · Am · F · G 화음을 4초씩. 화음마다 부풀었다 잦아든다. */
private fun music(): FloatArray {
    val chords = listOf(
        floatArrayOf(261.63f, 329.63f, 392.00f),
        floatArrayOf(220.00f, 261.63f, 329.63f),
        floatArrayOf(174.61f, 220.00f, 261.63f),
        floatArrayOf(196.00f, 246.94f, 293.66f),
    )
    val length = RATE * 4
    return FloatArray(length * chords.size) { i ->
        val notes = chords[i / length]
        val t = (i % length).toFloat() / RATE
        val swell = sin(PI.toFloat() * t / 4f)
        // 화음 위에 한 음씩 튕긴다.
        val beat = t % 1f
        val pluck = 0.12f * exp(-4f * beat) * tone(notes[t.toInt() % notes.size] * 2, beat)
        0.14f * swell * swell * notes.fold(0f) { sum, hertz -> sum + tone(hertz, t) + 0.3f * tone(hertz / 2, t) } + pluck * swell
    }
}

private fun rain(): FloatArray {
    val random = Random(1)
    var low = 0f
    var drop = 0f
    return seamless(RATE * 8) {
        low += 0.35f * (random.nextFloat() * 2 - 1 - low)
        if (random.nextInt(RATE / 40) == 0) drop = 0.5f * random.nextFloat()
        drop *= 0.98f
        0.35f * low + drop * (random.nextFloat() * 2 - 1)
    }
}

/** 갈색 잡음이 8초마다 밀려왔다 간다. */
private fun waves(): FloatArray {
    val random = Random(2)
    var brown = 0f
    return seamless(RATE * 16) { i ->
        brown = (brown + 0.05f * (random.nextFloat() * 2 - 1)) * 0.995f
        val swell = sin(PI.toFloat() * i / (RATE * 8f))
        brown * (0.15f + swell * swell)
    }
}

/** [length] 보다 조금 더 만들어 넘친 꼬리를 처음에 섞는다. */
private fun seamless(length: Int, sample: (Int) -> Float): FloatArray {
    val fade = RATE / 2
    val made = FloatArray(length + fade) { sample(it) }
    return FloatArray(length) { i ->
        if (i >= fade) made[i] else made[i] * (i.toFloat() / fade) + made[length + i] * (1 - i.toFloat() / fade)
    }
}

private fun wav(samples: FloatArray): ByteArray {
    val data = samples.size * 2
    val out = ByteArray(44 + data)
    fun text(at: Int, value: String) = value.forEachIndexed { i, c -> out[at + i] = c.code.toByte() }
    fun int(at: Int, value: Int, bytes: Int = 4) = repeat(bytes) { out[at + it] = (value shr (8 * it)).toByte() }
    text(0, "RIFF"); int(4, 36 + data); text(8, "WAVEfmt ")
    int(16, 16); int(20, 1, 2); int(22, 1, 2); int(24, RATE); int(28, RATE * 2); int(32, 2, 2); int(34, 16, 2)
    text(36, "data"); int(40, data)
    samples.forEachIndexed { i, sample -> int(44 + i * 2, (sample.coerceIn(-1f, 1f) * Short.MAX_VALUE).toInt(), 2) }
    return out
}

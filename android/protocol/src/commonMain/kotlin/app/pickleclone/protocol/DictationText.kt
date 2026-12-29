package app.pickleclone.protocol

// 입력칸의 받아쓴 구간과 녹음의 표본율. 위치는 UTF-16 이다.

private const val MAX_SPANS = 100

/** [from, to) 를 [length] 글자로 바꾼 뒤의 구간. 고친 자리는 구간에서 뺀다. */
private fun edit(spans: List<DictatedSpan>, from: Int, to: Int, length: Int): List<DictatedSpan> {
    val delta = length - (to - from)
    return spans.flatMap { span ->
        when {
            span.end <= from -> listOf(span)
            span.start >= to -> listOf(DictatedSpan(span.start + delta, span.end + delta))
            else -> listOfNotNull(
                if (span.start < from) DictatedSpan(span.start, from) else null,
                if (span.end > to) DictatedSpan(from + length, span.end + delta) else null,
            )
        }
    }
}

/** 입력칸의 커서와 받아쓴 구간. */
class DraftMarks {
    var text: String = ""
        private set
    var cursor: Int = 0
    var spans: List<DictatedSpan> = emptyList()
        private set

    /** 입력칸의 글이 [next] 가 됐다. 앞뒤에서 같은 부분을 빼고 남은 자리를 고친 것으로 본다. */
    fun edited(next: String, cursor: Int? = null) {
        if (next != text) {
            val shorter = minOf(text.length, next.length)
            var head = 0
            while (head < shorter && text[head] == next[head]) head++
            var tail = 0
            while (tail < shorter - head && text[text.length - 1 - tail] == next[next.length - 1 - tail]) tail++
            spans = edit(spans, head, text.length - tail, next.length - head - tail)
            // 커서를 알려 주지 않고 글이 바뀌면(예: 예문을 채움) 끝에 둔다.
            this.cursor = next.length
            text = next
        }
        if (cursor != null) this.cursor = cursor.coerceIn(0, text.length)
    }

    /** 받아쓴 글을 커서 자리에 넣은 새 글. 앞뒤 말과는 한 칸 띄운다. */
    fun insert(current: String, dictated: String): String {
        edited(current)
        val at = cursor.coerceIn(0, text.length)
        val before = if (at > 0 && !text[at - 1].isWhitespace()) " " else ""
        val after = if (at < text.length && !text[at].isWhitespace()) " " else ""
        val start = at + before.length
        val added = before + dictated + after
        spans = (edit(spans, at, at, added.length) + DictatedSpan(start, start + dictated.length)).sortedBy { it.start }
        text = text.substring(0, at) + added + text.substring(at)
        cursor = start + dictated.length
        return text
    }

    /** 앞뒤 빈칸을 뗀 [draft] 에서의 받아쓴 구간. */
    fun spansForSending(draft: String): List<DictatedSpan> {
        edited(draft)
        val lead = draft.length - draft.trimStart().length
        val length = draft.trim().length
        return spans.mapNotNull {
            val start = maxOf(it.start - lead, 0)
            val end = minOf(it.end - lead, length)
            if (start < end) DictatedSpan(start, end) else null
        }.take(MAX_SPANS)
    }
}

/** [fromRate] 의 mono 표본(-1..1)을 PCM16 16kHz little endian 으로 바꾼다. 조각으로 나눠 넣어도 이어진다. */
class Resampler(private val fromRate: Double, private val toRate: Double = 16_000.0) {
    private var position = 0.0
    private var sum = 0f
    private var count = 0

    fun add(samples: FloatArray): ByteArray {
        val out = ByteArray(((position + samples.size * toRate) / fromRate).toInt() * 2)
        var at = 0
        for (sample in samples) {
            sum += sample
            count++
            position += toRate
            if (position < fromRate) continue
            val value = (sum / count * 32_767).toInt().coerceIn(-32_768, 32_767)
            while (position >= fromRate && at + 1 < out.size) {
                position -= fromRate
                out[at++] = value.toByte()
                out[at++] = (value shr 8).toByte()
            }
            sum = 0f
            count = 0
        }
        return out
    }
}

/** PCM16 little endian 의 소리 크기(0..1). 말소리가 막대를 채우도록 키운다. */
fun pcmLevel(pcm: ByteArray, length: Int = pcm.size): Float {
    val samples = length / 2
    if (samples == 0) return 0f
    var sum = 0.0
    for (i in 0 until samples) {
        val value = ((pcm[i * 2 + 1].toInt() shl 8) or (pcm[i * 2].toInt() and 0xff)) / 32_768.0
        sum += value * value
    }
    return (kotlin.math.sqrt(sum / samples) * 6).toFloat().coerceIn(0f, 1f)
}

package kr.co.sandcorp.pickle.interpreter

import java.time.Instant
import java.util.Locale

private val ISO = Regex("""^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$""")

/** ISO 8601 UTC 문자열 → 밀리초. 꼴이 틀리면 타입 오류. */
private fun parseTime(v: Value, fn: String): Long {
    if (v !is Value.Str || !ISO.matches(v.v)) throw ExprTypeError("$fn: ISO 8601 UTC 시간이 아니다")
    return try {
        Instant.parse(v.v).toEpochMilli()
    } catch (_: java.time.DateTimeException) {
        throw ExprTypeError("$fn: 없는 시각이다")
    }
}

private fun two(n: Long) = n.toString().padStart(2, '0')

/** 0:23 · 1:02:03. 음수는 0:00. */
private fun fmtElapsed(from: Value, to: Value): Value {
    if (from is Value.Null || to is Value.Null) return Value.Str("")
    val secs = maxOf(0L, Math.floorDiv(parseTime(to, "fmtElapsed") - parseTime(from, "fmtElapsed"), 1000L))
    val h = secs / 3600
    val m = (secs % 3600) / 60
    val s = secs % 60
    return Value.Str(if (h > 0) "$h:${two(m)}:${two(s)}" else "$m:${two(s)}")
}

/** 방금 · N분 전 · N시간 전 · N일 전. 미래는 방금. */
private fun fmtAgo(time: Value, now: Value): Value {
    if (time is Value.Null || now is Value.Null) return Value.Str("")
    val secs = Math.floorDiv(parseTime(now, "fmtAgo") - parseTime(time, "fmtAgo"), 1000L)
    return Value.Str(
        when {
            secs < 60 -> "방금"
            secs < 3600 -> "${secs / 60}분 전"
            secs < 86400 -> "${secs / 3600}시간 전"
            else -> "${secs / 86400}일 전"
        },
    )
}

/** 512 B · 1.5 KB · 2.0 MB(1024 단위, 소수 한 자리). */
private fun fmtBytes(n: Value): Value {
    if (n is Value.Null) return Value.Str("")
    if (n !is Value.Num || !n.v.isFinite() || n.v < 0) throw ExprTypeError("fmtBytes: 0 이상의 숫자가 아니다")
    if (n.v < 1024) return Value.Str("${Math.floor(n.v).toLong()} B")
    val units = listOf("KB", "MB", "GB", "TB")
    var v = n.v / 1024
    var u = 0
    while (v >= 1024 && u < units.size - 1) {
        v /= 1024
        u++
    }
    return Value.Str(String.format(Locale.ROOT, "%.1f %s", v, units[u]))
}

private fun count(a: Value): Value = when (a) {
    is Value.Null -> Value.Num(0.0)
    is Value.Arr -> Value.Num(a.items.size.toDouble())
    else -> throw ExprTypeError("count: 배열이 아니다")
}

private fun last(a: Value): Value = when (a) {
    is Value.Null -> Value.Null
    is Value.Arr -> a.items.lastOrNull() ?: Value.Null
    else -> throw ExprTypeError("last: 배열이 아니다")
}

internal fun callFunction(name: String, args: List<Value>): Value = when (name) {
    "count" -> count(args[0])
    "last" -> last(args[0])
    "fmtElapsed" -> fmtElapsed(args[0], args[1])
    "fmtAgo" -> fmtAgo(args[0], args[1])
    "fmtBytes" -> fmtBytes(args[0])
    else -> throw ExprTypeError("모르는 함수: $name")
}

/** 파일 크기 표기(`fmtBytes` 와 같다): 512 B · 1.5 KB. 목록·채팅 파일 카드가 쓴다. */
fun formatBytes(n: Long): String = (fmtBytes(Value.Num(n.coerceAtLeast(0).toDouble())) as Value.Str).v

package app.pickleclone.ui

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import app.pickleclone.protocol.ChatItem
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.chat_day_today
import app.pickleclone.ui.resources.chat_day_yesterday
import app.pickleclone.ui.resources.chat_time_minutes
import app.pickleclone.ui.resources.chat_time_now
import kotlinx.coroutines.delay
import kotlinx.datetime.DateTimeUnit
import kotlinx.datetime.LocalDate
import kotlinx.datetime.TimeZone
import kotlinx.datetime.minus
import kotlinx.datetime.toLocalDateTime
import org.jetbrains.compose.resources.stringResource
import kotlin.time.Clock
import kotlin.time.Instant

private const val MINUTE_MS = 60_000L
private const val HOUR_MS = 60 * MINUTE_MS
private const val TICK_MS = 30_000L

/** 서버 시계의 지금(ms). 말풍선의 「몇 분 전」과 날짜 구분선이 읽는다. */
internal val LocalChatNow = compositionLocalOf<Long?> { null }

private fun millisOf(iso: String): Long? = runCatching { Instant.parse(iso).toEpochMilliseconds() }.getOrNull()

/** 한 시간 안의 말이 있는 동안만 다시 센다. */
@Composable
internal fun rememberChatNow(latest: String?, offsetMs: Long): Long {
    fun read() = Clock.System.now().toEpochMilliseconds() + offsetMs
    var now by remember(latest, offsetMs) { mutableLongStateOf(read()) }
    LaunchedEffect(latest, offsetMs) {
        val at = latest?.let(::millisOf) ?: return@LaunchedEffect
        while (now - at < HOUR_MS) {
            delay(TICK_MS)
            now = read()
        }
    }
    return now
}

/** 말풍선 아래의 시각: 방금, 몇 분 전, 그 뒤로는 시:분. */
@Composable
internal fun MessageTime(createdAt: String) {
    val at = millisOf(createdAt) ?: return
    val now = LocalChatNow.current ?: return
    val age = now - at
    val text = when {
        age < MINUTE_MS -> stringResource(Res.string.chat_time_now)
        age < HOUR_MS -> stringResource(Res.string.chat_time_minutes, (age / MINUTE_MS).toInt())
        else -> localOf(createdAt)?.clockTime() ?: return
    }
    Text(text, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** 날짜 구분선을 둘 말(key → 그 날). 올해는 날이, 지난 해는 달이 바뀌는 자리다. */
internal fun dayMarks(items: List<ChatItem>, thisYear: Int): Map<String, LocalDate> {
    val marks = LinkedHashMap<String, LocalDate>()
    var last: Any? = null
    for (item in items) {
        val date = localOf(item.createdAt)?.date ?: continue
        val group: Any = if (date.year == thisYear) date else date.year to date.month
        if (group != last) marks[item.key] = date
        last = group
    }
    return marks
}

@Composable
internal fun DaySeparator(date: LocalDate) {
    val now = LocalChatNow.current ?: return
    val today = Instant.fromEpochMilliseconds(now).toLocalDateTime(TimeZone.currentSystemDefault()).date
    val text = when {
        date == today -> stringResource(Res.string.chat_day_today)
        date == today.minus(1, DateTimeUnit.DAY) -> stringResource(Res.string.chat_day_yesterday)
        date.year == today.year -> date.monthDay()
        else -> date.yearMonth()
    }
    Text(
        text,
        Modifier.fillMaxWidth().semantics { heading() },
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
    )
}

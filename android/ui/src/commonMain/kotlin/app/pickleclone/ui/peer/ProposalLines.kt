package app.pickleclone.ui.peer

import app.pickleclone.ui.monthDayWithYear
import app.pickleclone.ui.thisYear
import app.pickleclone.ui.uiLanguage
import kotlinx.datetime.LocalDate
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import org.jetbrains.compose.resources.stringResource
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.PeerProposal
import app.pickleclone.protocol.PeerRow
import androidx.compose.material3.Text as AnnotatedText
import app.pickleclone.ui.resources.peer_arrow
import app.pickleclone.ui.resources.Res

/** 서버가 제안 줄에 넣는 시각(`formatStartsAt`): 「2026년 12월 26일 (토) 19:00」. */
private val STARTS_AT = Regex("""(\d{4})년 (\d+월 \d+일) \((.)\) (\d\d:\d\d)""")

/** 올해면 연도를 뺀다. */
data class StartsAt(val year: Int, val day: String, val weekday: String, val time: String) {
    /** 「12월 26일」을 화면 언어로. 올해면 연도를 뺀다. */
    private fun monthDay(thisYear: Int): String {
        val (month, date) = day.split("월 ", "일").let { it[0].toInt() to it[1].toInt() }
        return LocalDate(year, month, date).monthDayWithYear(thisYear)
    }

    private fun weekdayName(): String {
        val names = when (uiLanguage) {
            "en" -> listOf("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat")
            "ja" -> listOf("日", "月", "火", "水", "木", "金", "土")
            "zh-Hant" -> listOf("週日", "週一", "週二", "週三", "週四", "週五", "週六")
            "tr" -> listOf("Paz", "Pzt", "Sal", "Çar", "Per", "Cum", "Cmt")
            else -> return weekday
        }
        return names.getOrElse("일월화수목금토".indexOf(weekday)) { weekday }
    }

    fun date(thisYear: Int = thisYear()) = "${monthDay(thisYear)} (${weekdayName()})"

    /** 요일 없이 한 줄 요약에 쓰는 꼴. */
    fun short(thisYear: Int = thisYear()) = "${monthDay(thisYear)} $time"

    fun full(thisYear: Int = thisYear()) = "${date(thisYear)} $time"
}

fun parseStartsAt(value: String): StartsAt? =
    STARTS_AT.matchEntire(value)?.destructured?.let { (year, day, weekday, time) -> StartsAt(year.toInt(), day, weekday, time) }

internal fun startsAtOf(rows: List<PeerRow>): StartsAt? = rows.firstNotNullOfOrNull { parseStartsAt(it.value) }

internal fun PeerProposal.startsAt(): StartsAt? = startsAtOf(rows)

/** 값이 바뀐 자리: 앞에 함께 쓰는 말, 지난 값, 새 값. 날짜가 같으면 시각만 견준다. */
data class Changed(val same: String, val from: String, val to: String)

fun changed(from: String, to: String, thisYear: Int = thisYear()): Changed {
    val a = parseStartsAt(from)
    val b = parseStartsAt(to)
    if (a == null || b == null) return Changed("", from, to)
    if (a.date(thisYear) == b.date(thisYear)) return Changed(b.date(thisYear), a.time, b.time)
    return Changed("", a.full(thisYear), b.full(thisYear))
}

/** 보고 있던 [answered] 뒤에 열린 새 판이 시각을 바꿨으면 (지난 시각, 새 시각). */
internal fun timeChange(answered: PeerProposal, latest: List<PeerProposal>): Pair<String, String>? {
    val next = latest.filter { it.kind == answered.kind && it.status == "open" && it.version > answered.version }.maxByOrNull { it.version }
    val from = answered.rows.firstOrNull { parseStartsAt(it.value) != null }?.value ?: return null
    val to = next?.rows?.firstOrNull { parseStartsAt(it.value) != null }?.value ?: return null
    if (from == to) return null
    val change = changed(from, to)
    return change.from to change.to
}

/** 제안의 「이름 값」 한 줄. [previous] 와 다르면 지난 값에 줄을 긋고 새 값과 함께 짚는다. */
@Composable
fun ProposalLine(row: PeerRow, previous: String?) {
    Row(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.lg)) {
        Text(row.label, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (previous == null || previous == row.value) {
            Text(parseStartsAt(row.value)?.full() ?: row.value, style = MaterialTheme.typography.titleSmall)
        } else {
            val change = changed(previous, row.value)
            val mark = SpanStyle(background = PickleTheme.colors.askBand, color = PickleTheme.colors.onAskBand)
            val struck = SpanStyle(textDecoration = TextDecoration.LineThrough)
            val arrow = stringResource(Res.string.peer_arrow)
            AnnotatedText(
                buildAnnotatedString {
                    withStyle(mark) {
                        if (change.same.isNotEmpty()) append("${change.same} ")
                        withStyle(struck) { append(change.from) }
                        append(" $arrow ${change.to}")
                    }
                },
                style = MaterialTheme.typography.titleSmall,
            )
        }
    }
}

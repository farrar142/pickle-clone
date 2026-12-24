package kr.co.sandcorp.pickle.ui.peer

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.PeerProposal
import kr.co.sandcorp.pickle.protocol.PeerRow
import java.time.Year
import androidx.compose.material3.Text as AnnotatedText

/** 서버가 제안 줄에 넣는 시각(`formatStartsAt`): 「2026년 12월 26일 (토) 19:00」. */
private val STARTS_AT = Regex("""(\d{4})년 (\d+월 \d+일) \((.)\) (\d\d:\d\d)""")

/** 올해면 연도를 뺀다. */
internal data class StartsAt(val year: Int, val day: String, val weekday: String, val time: String) {
    private fun prefix(thisYear: Int) = if (year == thisYear) "" else "${year}년 "

    fun date(thisYear: Int = Year.now().value) = "${prefix(thisYear)}$day ($weekday)"

    /** 요일 없이 한 줄 요약에 쓰는 꼴. */
    fun short(thisYear: Int = Year.now().value) = "${prefix(thisYear)}$day $time"

    fun full(thisYear: Int = Year.now().value) = "${date(thisYear)} $time"
}

internal fun parseStartsAt(value: String): StartsAt? =
    STARTS_AT.matchEntire(value)?.destructured?.let { (year, day, weekday, time) -> StartsAt(year.toInt(), day, weekday, time) }

internal fun startsAtOf(rows: List<PeerRow>): StartsAt? = rows.firstNotNullOfOrNull { parseStartsAt(it.value) }

internal fun PeerProposal.startsAt(): StartsAt? = startsAtOf(rows)

/** 값이 바뀐 자리: 앞에 함께 쓰는 말, 지난 값, 새 값. 날짜가 같으면 시각만 견준다. */
internal data class Changed(val same: String, val from: String, val to: String)

internal fun changed(from: String, to: String, thisYear: Int = Year.now().value): Changed {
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
internal fun ProposalLine(row: PeerRow, previous: String?) {
    Row(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.lg)) {
        Text(row.label, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (previous == null || previous == row.value) {
            Text(parseStartsAt(row.value)?.full() ?: row.value, style = MaterialTheme.typography.titleSmall)
        } else {
            val change = changed(previous, row.value)
            val mark = SpanStyle(background = PickleTheme.colors.askBand, color = PickleTheme.colors.onAskBand)
            val struck = SpanStyle(textDecoration = TextDecoration.LineThrough)
            val arrow = stringResource(kr.co.sandcorp.pickle.R.string.peer_arrow)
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

package app.pickleclone.ui

import kotlinx.datetime.LocalDate

/** 생년월일 세 칸 입력의 검사. 화면과 따로 두어 순수하게 시험한다. */
enum class BirthIssue { Invalid, Future }

object BirthDateInput {
    /** 칸 길이. 칸이 이만큼 차면 다음 칸으로 넘어간다. */
    const val YEAR_LENGTH = 4
    const val PART_LENGTH = 2

    fun digits(v: String, max: Int): String = v.filter(Char::isDigit).take(max)

    /** 세 칸이 다 채워졌다(월·일은 한 자리도 된다). 덜 채웠으면 아직 검사하지 않는다. */
    fun filled(year: String, month: String, day: String): Boolean = year.length == YEAR_LENGTH && month.isNotEmpty() && day.isNotEmpty()

    /** 문제가 없으면 null. 덜 채운 상태도 null(막는 건 [isoOrNull]). */
    fun issue(year: String, month: String, day: String, today: LocalDate): BirthIssue? {
        if (!filled(year, month, day)) return null
        val date = parse(year, month, day) ?: return BirthIssue.Invalid
        return when {
            date.year < 1900 -> BirthIssue.Invalid
            date > today -> BirthIssue.Future
            else -> null
        }
    }

    /** 서버로 보낼 YYYY-MM-DD. 덜 채웠거나 잘못된 날짜면 null. */
    fun isoOrNull(year: String, month: String, day: String, today: LocalDate): String? {
        if (!filled(year, month, day) || issue(year, month, day, today) != null) return null
        return parse(year, month, day)?.toString()
    }

    /** 저장하면 바꿀 수 없게 되는 생년월일이다(한국의 만 19세 미만, 서버의 `birthLocked` 와 같다). */
    fun locks(iso: String, country: String?, today: LocalDate): Boolean {
        val born = LocalDate.parse(iso)
        val beforeBirthday = today.month.ordinal < born.month.ordinal || (today.month == born.month && today.day < born.day)
        return country == "KR" && today.year - born.year - (if (beforeBirthday) 1 else 0) < 19
    }

    private fun parse(year: String, month: String, day: String): LocalDate? = try {
        LocalDate(year.toInt(), month.toInt(), day.toInt())
    } catch (_: Exception) {
        null
    }
}

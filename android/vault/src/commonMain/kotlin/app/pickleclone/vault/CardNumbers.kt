package app.pickleclone.vault

import kotlinx.datetime.YearMonth

private val DIGIT_RUN = Regex("\\d(?:[ \\-]*\\d)*")
private val DIGIT_GROUP = Regex("\\d+")

/** 끝자리 검사(Luhn)가 맞는가. [digits] 는 숫자만. */
fun isLuhn(digits: String): Boolean {
    var sum = 0
    digits.reversed().forEachIndexed { i, c ->
        val n = c.digitToInt() * if (i % 2 == 1) 2 else 1
        sum += if (n > 9) n - 9 else n
    }
    return sum % 10 == 0
}

fun isCardNumber(digits: String): Boolean = digits.length in 13..19 && digits.all { it in '0'..'9' } && isLuhn(digits)

/**
 * 글에 카드 번호로 보이는 것이 있는가(명세 §6: Luhn 이 맞는 13~19자리, 사이에 공백·`-` 허용).
 * 옆에 다른 숫자를 붙여 적어도 잡도록 묶음 경계의 이어진 조합을 모두 본다.
 */
fun containsCardNumber(text: String): Boolean = DIGIT_RUN.findAll(text).any { run ->
    val groups = DIGIT_GROUP.findAll(run.value).map { it.value }.toList()
    groups.indices.any { from ->
        var joined = ""
        var found = false
        var to = from
        while (!found && to < groups.size && joined.length + groups[to].length <= 19) {
            joined += groups[to++]
            found = isCardNumber(joined)
        }
        found
    }
}

/** 「12/30」·「1230」·「12/2030」을 서버가 받는 `MM/YY`·`MM/YYYY` 로. 아니면 null. */
fun cardExpiry(text: String): String? {
    val digits = text.filterNot { it == '/' || it == ' ' || it == '-' }
    if ((digits.length != 4 && digits.length != 6) || !digits.all { it in '0'..'9' }) return null
    val month = digits.take(2)
    return if (month.toInt() in 1..12) "$month/${digits.drop(2)}" else null
}

/** [cardExpiry] 모양의 유효기간이 [today] 보다 앞인가. 카드는 적힌 달의 끝까지 쓴다. */
fun cardExpired(expiry: String, today: YearMonth): Boolean {
    val normalized = cardExpiry(expiry) ?: return false
    val year = normalized.substringAfter('/').toInt()
    return YearMonth(if (year < 100) 2000 + year else year, normalized.substringBefore('/').toInt()) < today
}

/** 입력칸에서 받은 카드. 로그·오류 글에 값이 나오지 않는다. */
class CardInput(val number: String, val expiry: String, val cvc: String, val holder: String, val zip: String = "") {
    override fun toString(): String = "CardInput"
}

enum class CardField { NUMBER, EXPIRY, CVC, HOLDER, ZIP }

enum class CardProblem { MISSING, WRONG, EXPIRED }

private val CVC = Regex("[0-9]{3,4}")
private const val HOLDER_MAX = 100
/** 서버의 검사와 같다. 나라마다 꼴이 달라 글자·숫자·공백·붙임표만 본다. */
private val ZIP = Regex("[A-Za-z0-9][A-Za-z0-9 -]{0,15}")

/** 저장할 수 없는 칸과 까닭. 값은 담지 않는다. */
fun cardProblems(card: CardInput, today: YearMonth): Map<CardField, CardProblem> = buildMap {
    fun check(field: CardField, value: String, ok: Boolean) {
        if (value.isBlank()) put(field, CardProblem.MISSING) else if (!ok) put(field, CardProblem.WRONG)
    }
    check(CardField.NUMBER, card.number, isCardNumber(card.number.filterNot { it == ' ' || it == '-' }))
    check(CardField.EXPIRY, card.expiry, cardExpiry(card.expiry) != null)
    if (cardExpired(card.expiry, today)) put(CardField.EXPIRY, CardProblem.EXPIRED)
    check(CardField.CVC, card.cvc, CVC.matches(card.cvc))
    check(CardField.HOLDER, card.holder, card.holder.trim().length <= HOLDER_MAX)
    // 선택 칸: 비어 있으면 문제가 아니다.
    if (card.zip.isNotBlank() && !ZIP.matches(card.zip.trim())) put(CardField.ZIP, CardProblem.WRONG)
}

/** 저장하는 사이트: 앞의 `www.` 를 뗀다(명세 §5). 서버가 준 호스트는 이미 소문자 punycode 다. */
fun storedSite(host: String): String = host.lowercase().removePrefix("www.")

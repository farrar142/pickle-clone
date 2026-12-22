package kr.co.sandcorp.pickle.vault

import java.net.IDN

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

/** 넣은 주소나 호스트를 저장하는 사이트로(명세 §5: punycode, 앞의 `www.` 제거). 사이트가 아니면 null. */
fun siteOf(input: String): String? {
    val host = input.trim().substringAfter("://").substringBefore('/').substringBefore('?').substringBefore('#').substringBefore(':')
    val ascii = try {
        IDN.toASCII(host)
    } catch (_: IllegalArgumentException) {
        return null
    }
    return storedSite(ascii).takeIf(VaultValues::isHost)
}

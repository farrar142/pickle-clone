package app.pickleclone.protocol

import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** 채팅에 적은 로그인 인증번호. 값은 대화로 보내지 않고 열린 인증번호 카드의 입력에만 쓴다(명세 21 §16.9). */
private val NAMED = Regex("(?:인증\\s*(?:번호|코드)|verification code|security code|\\bOTP\\b|認証(?:コード|番号)|確認コード)", RegexOption.IGNORE_CASE)
private val DIGITS = Regex("(?<![0-9A-Za-z])[0-9](?:[ -]?[0-9]){3,7}(?![0-9A-Za-z])")
private val LONE_TOKEN = Regex("(?=[A-Za-z-]*[0-9])[A-Za-z0-9-]{4,10}")
private const val SHORT_REST = 10

/** 번호를 건네는 글이면 번호, 아니면 null. 서버의 `typedLoginCode` 와 같은 규칙이다. */
fun typedLoginCode(text: String): String? {
    val t = text.trim()
    val digits = DIGITS.find(t)?.value
    if (digits != null) {
        val rest = t.replaceFirst(digits, "").filterNot { it.isWhitespace() || it in ".,!~" }
        if (rest.length > SHORT_REST && !NAMED.containsMatchIn(t)) return null
        return digits.filterNot { it == ' ' || it == '-' }
    }
    return t.takeIf { LONE_TOKEN.matches(it) }
}

data class OpenCodeCard(val requestId: String, val site: String)

/** 답을 기다리는 인증번호 카드. 여럿이면 가장 나중에 뜬 것. */
fun openCodeCard(cards: Map<String, CardSnapshot>): OpenCodeCard? =
    cards.values.sortedByDescending { it.eventSeq }.firstNotNullOfOrNull { card ->
        val state = card.state.jsonObject
        fun text(key: String) = state[key]?.jsonPrimitive?.contentOrNull
        if (text("form") != "code" || text("status") != "open") return@firstNotNullOfOrNull null
        OpenCodeCard(text("requestId") ?: return@firstNotNullOfOrNull null, text("site") ?: return@firstNotNullOfOrNull null)
    }

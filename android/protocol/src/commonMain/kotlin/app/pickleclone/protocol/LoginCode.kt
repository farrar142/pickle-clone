package app.pickleclone.protocol

import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** 채팅에 적은 로그인 인증번호. 값은 대화로 보내지 않고 열린 인증번호 카드의 입력에만 쓴다(명세 21 §16.9). */
private val NAMED = Regex("(?:인증\\s*(?:번호|코드)|verification code|security code|\\bOTP\\b|認証(?:コード|番号)|確認コード)", RegexOption.IGNORE_CASE)
private val DIGITS = Regex("(?<![0-9A-Za-z])[0-9](?:[ -]?[0-9]){3,7}(?![0-9A-Za-z])")
private val CARD_WORDS = Regex("(?:번호|코드|\\bcode\\b|コード|番号|驗證|验证|doğrulama|\\bkod)", RegexOption.IGNORE_CASE)
private val UNIT_AFTER = Regex("^\\s?(?:원|만\\s?원|천\\s?원|억|円|元|달러|%|개|명|년|won\\b|dollars?\\b|TL\\b)", RegexOption.IGNORE_CASE)
private val MONEY_BEFORE = Regex("[$₩¥€₺]\\s?$")
private val LONE_TOKEN = Regex("(?=(?:[A-Za-z-]*[0-9]){3})[A-Za-z0-9-]{4,10}")
private val HANDOVER = Regex("(?:여기|이거|자|요|이야|야|이에요|에요|예요|입니다|이요|왔어|왔습니다|넣어줘|넣어주세요|here|its|です|だよ|だ|これ|这是|這是|是|işte)*", RegexOption.IGNORE_CASE)
private val OTHER_NUMBER = Regex("(?:주문|예약|전화|계좌|운송장|우편)\\s*(?:번호|코드)|\\b(?:order|phone|booking|zip|postal)\\s+(?:number|code)\\b", RegexOption.IGNORE_CASE)

const val LOGIN_CODE_MASK = "••••"

/** [code] 는 입력에 쓸 값, [masked] 는 못 맡겼을 때 대신 보낼 글. */
data class TypedCode(val code: String, val masked: String)

/** 번호를 건네는 글이면 번호, 아니면 null. 서버의 `typedLoginCode` 와 같은 규칙이다. */
fun typedLoginCode(text: String): TypedCode? {
    val t = text.trim()
    val found = DIGITS.findAll(t).firstOrNull {
        !UNIT_AFTER.containsMatchIn(t.substring(it.range.last + 1)) && !MONEY_BEFORE.containsMatchIn(t.substring(0, it.range.first))
    }
    if (found != null) {
        val before = t.substring(0, found.range.first)
        val after = t.substring(found.range.last + 1)
        val rest = (before + after).filterNot { it.isWhitespace() || it in ".,!~:：'’=" }
        if (!HANDOVER.matches(rest) && (OTHER_NUMBER.containsMatchIn(t) || !(CARD_WORDS.containsMatchIn(t) || NAMED.containsMatchIn(t)))) return null
        return TypedCode(found.value.filterNot { it == ' ' || it == '-' }, before + LOGIN_CODE_MASK + after)
    }
    return if (LONE_TOKEN.matches(t)) TypedCode(t, LOGIN_CODE_MASK) else null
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

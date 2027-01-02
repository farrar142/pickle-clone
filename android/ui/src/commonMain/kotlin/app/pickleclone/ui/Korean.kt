package app.pickleclone.ui

/**
 * 받침 유무로 을/를을 고른다. 한글로 끝나지 않는 이름(영문·숫자)은 읽는 법을 알 수 없어
 * 「을(를)」처럼 둘 다 쓰지 않고 조사를 뺀다(빈 문자열) — 「Momo 세팅하는 중이에요」.
 */
fun objectParticle(word: String): String {
    val c = word.trimEnd().lastOrNull() ?: return "를"
    if (c !in '가'..'힣') return ""
    return if ((c - '가') % 28 == 0) "를" else "을"
}

/** 이/가. 한글로 끝나지 않는 이름은 [objectParticle] 처럼 조사를 뺀다. */
fun subjectParticle(word: String): String {
    val c = word.trimEnd().lastOrNull() ?: return "가"
    if (c !in '가'..'힣') return ""
    return if ((c - '가') % 28 == 0) "가" else "이"
}

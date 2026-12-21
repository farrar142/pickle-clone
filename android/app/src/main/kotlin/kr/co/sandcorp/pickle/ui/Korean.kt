package kr.co.sandcorp.pickle.ui

/** 받침 유무로 을/를을 고른다. 한글로 끝나지 않으면 읽는 법을 알 수 없어 「을(를)」로 둔다. */
fun objectParticle(word: String): String {
    val c = word.trimEnd().lastOrNull() ?: return "를"
    if (c !in '가'..'힣') return "을(를)"
    return if ((c - '가') % 28 == 0) "를" else "을"
}

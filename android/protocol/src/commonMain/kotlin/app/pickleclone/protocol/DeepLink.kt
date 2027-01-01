package app.pickleclone.protocol

/** `pickle://` 주소(명세 21 §16.30). 어느 앱·웹 페이지나 부를 수 있어, 여는 것만 하고 걸거나 보내지 않는다. */
sealed interface DeepLink {
    data object Chat : DeepLink

    /** 누른 사람에게 물은 뒤에만 건다. */
    data object Call : DeepLink

    data object Account : DeepLink

    /** 입력칸에 채워 둔다. */
    data class Draft(val text: String) : DeepLink

    companion object {
        private const val SCHEME = "pickle://"
        private const val DRAFT_MAX = 4_000

        fun parse(url: String?): DeepLink? {
            val trimmed = url?.trim() ?: return null
            if (!trimmed.startsWith(SCHEME, ignoreCase = true)) return null
            val rest = trimmed.substring(SCHEME.length).substringBefore('#')
            return when (rest.substringBefore('?').trimEnd('/').lowercase()) {
                "chat" -> Chat
                "call" -> Call
                "account" -> Account
                "draft" -> Draft(
                    rest.substringAfter('?', "").split('&').firstOrNull { it.startsWith("text=") }
                        ?.let { runCatching { decodeQueryPart(it.removePrefix("text=")) }.getOrNull() }
                        .orEmpty().take(DRAFT_MAX),
                )
                else -> null
            }
        }
    }
}

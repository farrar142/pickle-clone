package kr.co.sandcorp.pickle.protocol

import java.net.URI

/** 연락처 추가 링크(`/add/{피클 ID}`). QR 도 같은 값이다(명세 05 §10). */
object ContactLink {
    private const val PATH = "/add/"
    private val ID = Regex("[A-Za-z0-9]{1,32}")

    fun of(serverBaseUrl: String, contactId: String): String = serverBaseUrl.trimEnd('/') + PATH + contactId

    /** 우리 서버의 추가 링크면 피클 ID, 아니면 null. */
    fun parse(url: String?, serverBaseUrl: String): String? {
        if (url.isNullOrBlank()) return null
        val uri = runCatching { URI(url.trim()) }.getOrNull() ?: return null
        val path = uri.path ?: return null
        if (uri.host != URI(serverBaseUrl).host || !path.startsWith(PATH)) return null
        return path.removePrefix(PATH).takeIf(ID::matches)
    }
}

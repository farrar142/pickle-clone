package kr.co.sandcorp.pickle.protocol

import java.net.URI

/** 초대 링크(`/join/{초대 코드}`, 명세 05 §12). */
object JoinLink {
    private const val PATH = "/join/"
    private val CODE = Regex("[A-Za-z0-9-]{1,32}")

    /** 우리 서버의 초대 링크면 초대 코드, 아니면 null. */
    fun parse(url: String?, serverBaseUrl: String): String? {
        if (url.isNullOrBlank()) return null
        val uri = runCatching { URI(url.trim()) }.getOrNull() ?: return null
        val path = uri.path ?: return null
        if (uri.host != URI(serverBaseUrl).host || !path.startsWith(PATH)) return null
        return path.removePrefix(PATH).takeIf(CODE::matches)
    }
}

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

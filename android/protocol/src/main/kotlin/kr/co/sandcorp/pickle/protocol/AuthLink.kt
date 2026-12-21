package kr.co.sandcorp.pickle.protocol

import java.net.URI
import java.net.URLDecoder

/** 로그인이 끝나 App Link 로 앱에 돌아온 주소를 읽은 결과. */
sealed interface AuthLinkResult {
    data class Ticket(val ticket: String) : AuthLinkResult

    /** `?error=` 가 온 경우(`access_denied`·`state_expired`·`invite_required`·`server_error` 등). */
    data class Error(val code: String) : AuthLinkResult

    /** 로그인 복귀 주소인데 티켓도 오류도 없다. */
    data object MissingTicket : AuthLinkResult

    /** 로그인 복귀 주소가 아니다. */
    data object NotAuthLink : AuthLinkResult
}

object AuthLink {
    const val PATH = "/app/ticket"

    fun parse(url: String?, serverBaseUrl: String): AuthLinkResult {
        if (url.isNullOrBlank()) return AuthLinkResult.NotAuthLink
        val uri = try {
            URI(url)
        } catch (_: Exception) {
            return AuthLinkResult.NotAuthLink
        }
        val base = URI(serverBaseUrl)
        if (uri.host != base.host || uri.path != PATH) return AuthLinkResult.NotAuthLink
        val query = (uri.rawQuery ?: "")
            .split('&')
            .filter { it.isNotEmpty() }
            .associate {
                val i = it.indexOf('=')
                val k = if (i < 0) it else it.substring(0, i)
                val v = if (i < 0) "" else it.substring(i + 1)
                URLDecoder.decode(k, "UTF-8") to URLDecoder.decode(v, "UTF-8")
            }
        query["error"]?.takeIf { it.isNotBlank() }?.let { return AuthLinkResult.Error(it) }
        query["t"]?.takeIf { it.isNotBlank() }?.let { return AuthLinkResult.Ticket(it) }
        return AuthLinkResult.MissingTicket
    }
}

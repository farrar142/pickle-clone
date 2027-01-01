package app.pickleclone.protocol

import io.ktor.http.decodeURLQueryComponent
import platform.Foundation.NSURLComponents

internal actual fun parseUri(url: String): LinkUri? {
    // `java.net.URI` 처럼 공백·제어 문자·역슬래시가 든 것은 주소로 보지 않는다.
    if (url.any { it <= ' ' || it == '\\' || it.code == 0x7f || (it.code > 0x7f && (it.isWhitespace() || it.isISOControl())) }) return null
    // `java.net.URI` 는 비 ASCII 글자를 받고, 퍼센트 인코딩이 든 호스트는 호스트로 보지 않는다.
    val parts = NSURLComponents.componentsWithString(encodeNonAscii(url), encodingInvalidCharacters = false) ?: return null
    return LinkUri(parts.percentEncodedHost?.takeUnless { '%' in it }, parts.path, parts.percentEncodedQuery, parts.port?.intValue ?: -1)
}

private fun encodeNonAscii(url: String): String = buildString {
    for (byte in url.encodeToByteArray()) {
        val code = byte.toInt() and 0xff
        if (code < 0x80) append(code.toChar()) else append('%').append(code.toString(16).uppercase().padStart(2, '0'))
    }
}

internal actual fun decodeQueryPart(text: String): String = text.decodeURLQueryComponent(plusIsSpace = true)

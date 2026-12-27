package app.pickleclone.protocol

import io.ktor.http.decodeURLQueryComponent
import platform.Foundation.NSURLComponents

internal actual fun parseUri(url: String): LinkUri? {
    // `java.net.URI` 처럼 공백·제어 문자·역슬래시가 든 것은 주소로 보지 않는다.
    if (url.any { it <= ' ' || it == '\\' || it.code == 0x7f }) return null
    val parts = NSURLComponents.componentsWithString(url, encodingInvalidCharacters = false) ?: return null
    return LinkUri(parts.host, parts.path, parts.percentEncodedQuery)
}

internal actual fun decodeQueryPart(text: String): String = text.decodeURLQueryComponent(plusIsSpace = true)

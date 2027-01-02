package app.pickleclone.protocol

import java.net.URI
import java.net.URLDecoder

internal actual fun parseUri(url: String): LinkUri? = runCatching { URI(url) }.getOrNull()?.let { LinkUri(it.host, it.path, it.rawQuery, it.port) }

internal actual fun decodeQueryPart(text: String): String = URLDecoder.decode(text, "UTF-8")

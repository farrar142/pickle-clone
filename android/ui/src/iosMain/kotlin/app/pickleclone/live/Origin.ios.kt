package app.pickleclone.live

import platform.Foundation.NSURLComponents

internal actual fun originOf(url: String): String? {
    val parts = NSURLComponents.componentsWithString(url) ?: return null
    val scheme = parts.scheme?.lowercase() ?: return null
    if (scheme != "http" && scheme != "https") return null
    val host = parts.host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
    val port = parts.port?.intValue ?: if (scheme == "https") 443 else 80
    return "$scheme://$host:$port"
}

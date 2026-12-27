package app.pickleclone.live

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

internal actual fun originOf(url: String): String? = url.toHttpUrlOrNull()?.let { "${it.scheme}://${it.host}:${it.port}" }

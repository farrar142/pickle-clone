package app.pickleclone

import platform.Foundation.NSURLComponents

/** 빌드 설정으로 받은 서버 주소. https 만 쓰고, 개발 빌드([allowLocalHttp])만 로컬 http 를, 실기기 시험 빌드([allowRemoteHttp])만 바깥 http 를 연다(명세 13). */
fun serverUrl(value: String, allowLocalHttp: Boolean, allowRemoteHttp: Boolean = false): String {
    val url = value.trim().trimEnd('/')
    val parts = NSURLComponents.componentsWithString(url)
    val scheme = parts?.scheme?.lowercase()
    val host = parts?.host?.lowercase().orEmpty()
    require(host.isNotEmpty() && (scheme == "https" || scheme == "http" && (allowRemoteHttp || allowLocalHttp && isLocal(host)))) { "쓸 수 없는 서버 주소다: $url" }
    return url
}

/** 점 없는 이름, `.local`, 루프백·사설 주소. */
private fun isLocal(host: String): Boolean {
    if ('.' !in host || host.endsWith(".local")) return true
    val octets = host.split('.').map { it.toIntOrNull() ?: return false }
    return isPrivateV4(octets)
}

internal fun isPrivateV4(octets: List<Int>): Boolean {
    if (octets.size != 4 || octets.any { it !in 0..255 }) return false
    val (a, b) = octets
    return a == 10 || a == 127 || a == 192 && b == 168 || a == 172 && b in 16..31
}

package app.pickleclone

import platform.Foundation.NSURLComponents

/** 빌드 설정으로 받은 서버 주소. https 만 쓰고, 개발 빌드([allowLocalHttp])만 로컬 http 를 연다(명세 13). */
fun serverUrl(value: String, allowLocalHttp: Boolean): String {
    val url = value.trim().trimEnd('/')
    val parts = NSURLComponents.componentsWithString(url)
    val scheme = parts?.scheme?.lowercase()
    val host = parts?.host?.lowercase().orEmpty()
    require(host.isNotEmpty() && (scheme == "https" || scheme == "http" && allowLocalHttp && isLocal(host))) { "쓸 수 없는 서버 주소다: $url" }
    return url
}

private val PRIVATE_V4 = Regex("""(127|10)\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+""")

/** 점 없는 이름, `.local`, 루프백·사설 주소. */
private fun isLocal(host: String) = '.' !in host || host.endsWith(".local") || PRIVATE_V4.matches(host)

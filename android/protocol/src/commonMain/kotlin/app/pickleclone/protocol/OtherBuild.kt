package app.pickleclone.protocol

/**
 * 다른 서버를 쓰는 이 앱의 다른 빌드(운영 ↔ 스테이징). 빌드는 링크의 호스트와 포트로 가린다.
 * [serverUrl] 이 비면 가려내지 않는다. [staging] 은 그 다른 빌드가 스테이징인가다.
 */
class OtherBuild(private val serverUrl: String, val staging: Boolean) {
    /** 앱이 받는 주소(로그인·연결 복귀, 추가·초대·프로필) 가운데 다른 빌드의 것인가. 내 서버 [ownServerUrl] 의 것이면 아니다. */
    fun owns(url: String?, ownServerUrl: String): Boolean {
        val uri = url?.trim()?.takeIf { it.isNotEmpty() }?.let(::parseUri) ?: return false
        val path = uri.path ?: return false
        if (path !in RETURN_PATHS && PREFIXES.none { path.startsWith(it) && path.length > it.length }) return false
        val server = serverOf(uri) ?: return false
        return server == serverOf(parseUri(serverUrl)) && server != serverOf(parseUri(ownServerUrl))
    }

    /** 앱 스킴 주소(`<스킴>://<서버 호스트><경로>`)도 맞도록 스킴은 보지 않고, 기본 포트는 적지 않은 것과 같다. */
    private fun serverOf(uri: LinkUri?): Pair<String, Int>? =
        uri?.host?.let { host -> host.lowercase() to (uri.port.takeUnless { it == 80 || it == 443 } ?: -1) }

    private companion object {
        val RETURN_PATHS = setOf(AuthLink.PATH, "/app/connect")
        val PREFIXES = listOf("/add/", "/join/", "/u/")
    }
}

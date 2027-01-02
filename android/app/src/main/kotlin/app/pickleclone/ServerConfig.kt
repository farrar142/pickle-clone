package app.pickleclone

import app.pickleclone.protocol.OtherBuild

object ServerConfig {
    /** 빌드 설정(`-Ppickle.serverUrl` 또는 `PICKLE_SERVER_URL`)으로 바뀐다. */
    const val BASE_URL = BuildConfig.SERVER_BASE_URL

    /** 다른 빌드(운영 ↔ 스테이징)의 서버. 그 링크를 알아보는 데만 쓴다. */
    val OTHER_BUILD = OtherBuild(BuildConfig.OTHER_SERVER_URL, staging = BuildConfig.FLAVOR != "staging")
    /** 직접 조작 화면의 주소(`PICKLE_LIVE_URL`). 비어 있으면 화면을 열지 않는다. */
    const val LIVE_URL = BuildConfig.LIVE_URL
    const val HEALTH_PATH = "/healthz"
}

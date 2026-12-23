package kr.co.sandcorp.pickle

object ServerConfig {
    /** 빌드 설정(`-Ppickle.serverUrl` 또는 `PICKLE_SERVER_URL`)으로 바뀐다. 기본은 운영 서버. */
    const val BASE_URL = BuildConfig.SERVER_BASE_URL
    /** 직접 조작 화면의 주소(`PICKLE_LIVE_URL`). 비어 있으면 화면을 열지 않는다. */
    const val LIVE_URL = BuildConfig.LIVE_URL
    const val HEALTH_PATH = "/healthz"
}

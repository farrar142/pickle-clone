package kr.co.sandcorp.pickle

object ServerConfig {
    /** 빌드 설정(`-Ppickle.serverUrl` 또는 `PICKLE_SERVER_URL`)으로 바뀐다. 기본은 운영 서버. */
    const val BASE_URL = BuildConfig.SERVER_BASE_URL
    const val HEALTH_PATH = "/healthz"
}

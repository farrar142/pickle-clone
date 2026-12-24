package kr.co.sandcorp.pickle

import android.content.Context
import kr.co.sandcorp.pickle.protocol.ServerPin
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** `self` 빌드가 붙는 서버: 첫 화면에서 넣은 주소와 사용자가 확인한 인증서 지문(명세 08 §16). */
object SelfServer {
    const val DEFAULT_PORT = 8443
    private const val PREFS = "pickle_server"
    private const val URL = "url"
    private const val PIN = "pin"

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** 저장한 것을 [ServerConfig] 와 [ServerPin] 에 넣는다. 없으면 빈 지문이라 어디에도 붙지 않는다. */
    fun load(context: Context) {
        val prefs = prefs(context)
        ServerConfig.BASE_URL = prefs.getString(URL, null).orEmpty()
        ServerPin.fingerprint = prefs.getString(PIN, null).orEmpty()
    }

    fun saved(context: Context): Boolean = prefs(context).contains(URL) && prefs(context).contains(PIN)

    fun save(context: Context, url: HttpUrl, pin: String) {
        prefs(context).edit().putString(URL, url.toString().trimEnd('/')).putString(PIN, pin).commit()
        load(context)
    }

    fun clear(context: Context) {
        prefs(context).edit().clear().commit()
    }

    /** 사용자가 넣은 주소(`192.0.2.10`, `192.0.2.10:8443`, `https://…`)를 https 주소로. 포트를 안 적으면 [DEFAULT_PORT]. */
    fun parse(input: String): HttpUrl? {
        val address = input.trim().substringAfter("://").substringBefore('/')
        if (address.isEmpty() || address.any { it.isWhitespace() || it == '@' || it == '?' || it == '#' }) return null
        val url = "https://$address".toHttpUrlOrNull() ?: return null
        val hasPort = address.substringAfterLast(']').contains(':')
        return if (hasPort) url else url.newBuilder().port(DEFAULT_PORT).build()
    }
}

package kr.co.sandcorp.pickle.protocol

import okhttp3.OkHttpClient
import java.io.IOException
import java.net.InetSocketAddress
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

/**
 * 셀프 서버의 인증서 고정(명세 08 §16). 자체 서명 인증서라 발급 기관·주소 이름 대신 지문만 본다.
 * 지문이 다르면 TLS 를 맺지 않아 아무것도 보내지 않는다.
 */
object ServerPin {
    /** null 이면 고정하지 않고 평소 검사를 한다(prod·staging). `self` 빌드는 클라이언트를 만들기 전에 채운다. 빈 값은 모두 거절. */
    @Volatile
    var fingerprint: String? = null

    /** 인증서(DER) SHA-256 의 앞 16자. 서버의 `logs setup` 이 찍는 값과 같다. */
    fun of(certificate: X509Certificate): String =
        MessageDigest.getInstance("SHA-256").digest(certificate.encoded).take(8).joinToString("") { "%02X".format(it) }

    /** 그 주소가 내는 인증서의 지문. 핸드셰이크에서 인증서만 적고 끊는다(요청을 보내지 않는다). 못 닿으면 [IOException]. */
    fun probe(host: String, port: Int, timeoutMs: Int = 10_000): String {
        var seen: String? = null
        val recorder = trustManager { chain ->
            seen = of(chain.first())
            throw CertificateException("지문만 읽는다")
        }
        try {
            java.net.Socket().use { raw ->
                raw.connect(InetSocketAddress(host, port), timeoutMs)
                raw.soTimeout = timeoutMs
                (context(recorder).socketFactory.createSocket(raw, host, port, true) as SSLSocket).use { it.startHandshake() }
            }
        } catch (e: IOException) {
            return seen ?: throw e
        }
        throw IOException("인증서를 읽지 못했다")
    }

    internal fun apply(builder: OkHttpClient.Builder, pin: String) {
        fun matches(chain: Array<out X509Certificate>) = chain.firstOrNull()?.let(::of) == pin
        val trust = trustManager { chain -> if (!matches(chain)) throw CertificateException("인증서 지문이 다르다") }
        builder.sslSocketFactory(context(trust).socketFactory, trust)
        builder.hostnameVerifier { _, session -> session.peerCertificates.firstOrNull().let { it is X509Certificate && of(it) == pin } }
    }

    private fun trustManager(check: (Array<out X509Certificate>) -> Unit): X509TrustManager = object : X509TrustManager {
        override fun checkClientTrusted(chain: Array<out X509Certificate>, authType: String) = throw CertificateException("서버 전용")

        override fun checkServerTrusted(chain: Array<out X509Certificate>, authType: String) {
            if (chain.isEmpty()) throw CertificateException("인증서가 없다")
            check(chain)
        }

        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }

    private fun context(trust: X509TrustManager): SSLContext =
        SSLContext.getInstance("TLS").apply { init(null, arrayOf<TrustManager>(trust), SecureRandom()) }
}

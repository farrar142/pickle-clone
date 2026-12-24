package kr.co.sandcorp.pickle.protocol

import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test
import java.io.IOException

class ServerPinTest {
    // 셀프 서버처럼 자체 서명이고, 접속하는 주소 이름이 인증서에 없다.
    private val certificate = HeldCertificate.Builder().commonName("pickle-self").addSubjectAlternativeName("self.invalid").build()
    private val pin = ServerPin.of(certificate.certificate)
    private val server = MockWebServer()

    @Before
    fun start() {
        server.useHttps(HandshakeCertificates.Builder().heldCertificate(certificate).build().sslSocketFactory(), false)
        server.enqueue(MockResponse().setBody("ok"))
        server.start()
    }

    @After
    fun stop() = server.shutdown()

    private fun get(pin: String) =
        pickleHttpClient(zone = { "Asia/Seoul" }, pin = pin).newCall(Request.Builder().url(server.url("/")).build()).execute().use { it.body.string() }

    @Test
    fun 고정한_지문이면_이름이_달라도_붙는다() {
        assertEquals("ok", get(pin))
    }

    @Test
    fun 다른_지문이면_아무것도_보내지_않는다() {
        for (wrong in listOf("0000000000000000", "")) assertThrows(IOException::class.java) { get(wrong) }
        assertEquals(0, server.requestCount)
    }

    @Test
    fun 지문_읽기는_요청_없이_인증서의_지문을_돌려준다() {
        assertEquals(pin, ServerPin.probe(server.hostName, server.port))
        assertEquals(16, pin.length)
        assertEquals(0, server.requestCount)
    }
}

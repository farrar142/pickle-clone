package kr.co.sandcorp.pickle.protocol

import org.junit.Assert.assertEquals
import org.junit.Test

class AuthLinkTest {
    private val base = "https://pickle.sandcorp.co.kr"

    private fun parse(url: String?) = AuthLink.parse(url, base)

    @Test
    fun 티켓이_오면_티켓() {
        assertEquals(AuthLinkResult.Ticket("abc-123"), parse("$base/app/ticket?t=abc-123"))
    }

    @Test
    fun 오류_코드가_오면_오류() {
        assertEquals(AuthLinkResult.Error("invite_required"), parse("$base/app/ticket?error=invite_required"))
        assertEquals(AuthLinkResult.Error("access_denied"), parse("$base/app/ticket?error=access_denied"))
    }

    @Test
    fun 오류가_티켓보다_먼저() {
        assertEquals(AuthLinkResult.Error("server_error"), parse("$base/app/ticket?t=x&error=server_error"))
    }

    @Test
    fun 티켓도_오류도_없이_돌아오면_MissingTicket() {
        assertEquals(AuthLinkResult.MissingTicket, parse("$base/app/ticket"))
        assertEquals(AuthLinkResult.MissingTicket, parse("$base/app/ticket?t="))
        assertEquals(AuthLinkResult.MissingTicket, parse("$base/app/ticket?foo=bar"))
    }

    @Test
    fun 다른_주소는_로그인_복귀가_아니다() {
        assertEquals(AuthLinkResult.NotAuthLink, parse(null))
        assertEquals(AuthLinkResult.NotAuthLink, parse(""))
        assertEquals(AuthLinkResult.NotAuthLink, parse("$base/other?t=x"))
        assertEquals(AuthLinkResult.NotAuthLink, parse("https://evil.example/app/ticket?t=x"))
        assertEquals(AuthLinkResult.NotAuthLink, parse("not a url"))
    }

    @Test
    fun 퍼센트_인코딩은_풀어_읽는다() {
        assertEquals(AuthLinkResult.Ticket("a b"), parse("$base/app/ticket?t=a%20b"))
    }
}

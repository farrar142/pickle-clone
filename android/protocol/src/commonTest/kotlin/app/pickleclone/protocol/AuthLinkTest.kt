package app.pickleclone.protocol

import kotlin.test.Test
import kotlin.test.assertEquals

class AuthLinkTest {
    private val base = "https://pickle.example.com"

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
    fun 호스트의_퍼센트_인코딩은_받지_않고_쿼리의_비ASCII_는_받는다() {
        assertEquals(AuthLinkResult.NotAuthLink, parse("https://pickle%2Eexample.com/app/ticket?t=x"))
        assertEquals(AuthLinkResult.Ticket("한글"), parse("$base/app/ticket?t=한글"))
        assertEquals(AuthLinkResult.NotAuthLink, parse("$base/app/ticket?t=a\u00a0b"))
    }

    @Test
    fun 퍼센트_인코딩은_풀어_읽는다() {
        assertEquals(AuthLinkResult.Ticket("a b"), parse("$base/app/ticket?t=a%20b"))
    }
}

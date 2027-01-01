package app.pickleclone.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject

class LoginCodeTest {
    @Test
    fun 번호를_건네는_글만_번호로_읽는다() {
        assertEquals(TypedCode("482913", "••••"), typedLoginCode("482913"))
        assertEquals(TypedCode("482913", "인증번호는 •••• 이에요"), typedLoginCode("인증번호는 482 913 이에요"))
        assertEquals("A1B2C3", typedLoginCode("A1B2C3")?.code)
        assertEquals("482913", typedLoginCode("문자로 온 번호가 482913인데 빨리 넣어 줘")?.code)
        assertNull(typedLoginCode("150000원 넘으면 취소해"))
        assertNull(typedLoginCode("iphone15"))
        assertNull(typedLoginCode("2027년 1월에 제주도 가는 표를 알아봐 줘"))
        assertNull(typedLoginCode("고마워"))
    }

    @Test
    fun 답을_기다리는_가장_나중의_인증번호_카드를_고른다() {
        fun card(id: String, status: String, seq: Long, form: String = "code") = CardSnapshot(
            buildJsonObject {
                put("requestId", JsonPrimitive(id))
                put("form", JsonPrimitive(form))
                put("status", JsonPrimitive(status))
                put("site", JsonPrimitive("shop.example"))
            },
            seq,
        )
        val cards = mapOf("a" to card("old", "open", 1), "b" to card("new", "open", 2), "c" to card("done", "done", 3), "d" to card("login", "open", 4, "login"))
        assertEquals(OpenCodeCard("new", "shop.example"), openCodeCard(cards))
        assertNull(openCodeCard(mapOf("c" to card("done", "done", 3))))
    }
}

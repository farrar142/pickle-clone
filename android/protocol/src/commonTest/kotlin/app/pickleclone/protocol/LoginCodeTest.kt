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
    }

    @Test
    fun 번호만_적었거나_번호를_알려_주는_말만_번호로_본다() {
        val table = listOf(
            "482913" to "482913",
            " 482 913 이야" to "482913",
            "여기 482913" to "482913",
            "482913 왔어요" to "482913",
            "it's 4821" to "4821",
            "482913です" to "482913",
            "인증번호는 482913이에요, 빨리 해 줘" to "482913",
            "문자로 온 번호가 482913인데 빨리 넣어 줘" to "482913",
            "簡訊收到的驗證碼是 482913 請幫我輸入一下" to "482913",
            "Doğrulama kodu 482913" to "482913",
            "A1B2C3" to "A1B2C3",
            "3000원만 써" to null,
            "2027년 예약해" to null,
            "3시 30분으로 해 줘" to null,
            "1234로 예약해" to null,
            "150000원 넘으면 취소해" to null,
            "\$1500 까지만" to null,
            "주문번호 1234567 취소해" to null,
            "iphone15" to null,
            "그만해 줘" to null,
        )
        assertEquals(table, table.map { (said, _) -> said to typedLoginCode(said)?.code })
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

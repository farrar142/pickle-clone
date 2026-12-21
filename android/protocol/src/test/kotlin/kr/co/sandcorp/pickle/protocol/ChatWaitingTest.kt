package kr.co.sandcorp.pickle.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test

class ChatWaitingTest {
    private fun text(role: String, failed: Boolean = false, pending: Boolean = false) =
        ChatItem("k$role", "id$role", null, role, "text", JsonObject(mapOf("text" to JsonPrimitive("x"))), null, pending = pending, failed = failed)

    private fun choice(selected: String?) = ChatItem(
        "c", "c", null, "pickle", "choice",
        JsonObject(buildMap {
            put("text", JsonPrimitive("q"))
            put("options", JsonArray(emptyList()))
            if (selected != null) put("selected", JsonPrimitive(selected))
        }),
        null,
    )

    private fun state(vararg items: ChatItem) = ChatState(items = items.toList())

    @Test
    fun 내_말이_마지막이면_답을_기다린다() {
        assertEquals(true, state(text("pickle"), text("user")).awaitingReply)
    }

    @Test
    fun 피클의_말이_마지막이면_기다리지_않는다() {
        assertEquals(false, state(text("user"), text("pickle")).awaitingReply)
        assertEquals(false, state().awaitingReply)
    }

    @Test
    fun 못_보낸_말은_기다리는_게_아니다() {
        assertEquals(false, state(text("user", failed = true)).awaitingReply)
    }

    @Test
    fun 서버에_안_닿은_말은_피클이_받지_않았으니_기다리지_않는다() {
        assertEquals(false, state(text("user", pending = true)).awaitingReply)
    }

    @Test
    fun 고른_선택지_뒤에는_기다리고_안_고른_카드는_아니다() {
        assertEquals(true, state(choice("a")).awaitingReply)
        assertEquals(false, state(choice(null)).awaitingReply)
    }
}

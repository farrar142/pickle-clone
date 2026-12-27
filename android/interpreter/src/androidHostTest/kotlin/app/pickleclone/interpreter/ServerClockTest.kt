package app.pickleclone.interpreter

import java.time.Instant
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test

class ServerClockTest {
    @Test
    fun now_보정_전부() {
        val doc = Fixtures.json("clock.json")
        for (c in doc.cases()) {
            val clock = ServerClock.parse(c.str("serverTime"), c.str("deviceAtHello"))
            assertEquals(c.name(), c.str("expectNow"), clock.nowString(Instant.parse(c.str("deviceNow"))))
        }
    }

    @Test
    fun 보정한_now_로_경과를_계산한다() {
        val c = Fixtures.json("clock.json").getValue("withExpression").jsonObject
        val clock = ServerClock.parse(c.str("serverTime"), c.str("deviceAtHello"))
        val now = clock.nowString(Instant.parse(c.str("deviceNow")))
        val scope = mapOf(
            "state" to Value.Obj(mapOf("startedAt" to Value.Str(c.str("startedAt")))),
            "now" to Value.Str(now),
        )
        assertEquals(Value.Str(c.str("expect")), evaluate(parseExpression(c.str("expr")), scope))
    }

    private fun kotlinx.serialization.json.JsonObject.str(key: String) = getValue(key).jsonPrimitive.content
}

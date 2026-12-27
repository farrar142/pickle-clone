package app.pickleclone.interpreter

import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlin.test.fail
import kotlin.test.Test

class ExpressionFixturesTest {
    private fun run(block: () -> Value): Pair<Value?, String?> = try {
        block() to null
    } catch (_: ExprSyntaxError) {
        null to "syntax"
    } catch (_: ExprTypeError) {
        null to "type"
    }

    @Test
    fun 식_경계_전부() {
        val cases = Fixtures.json("expressions.json").cases()
        assertTrue(cases.size > 80, "식 시험 건수")
        val failures = cases.mapNotNull { c ->
            val expect = c.getValue("expect")
            val scope = c["scope"].scope()
            val (value, error) = run { evaluate(parseExpression(c.getValue("expr").jsonPrimitiveContent()), scope) }
            val want = expect.errorKind()
            if (want != null) {
                if (error != want) "${c.name()}: 오류 $want 를 기대했으나 $error / $value" else null
            } else if (error != null || value != expect.toValue()) {
                "${c.name()}: ${expect.toValue()} 를 기대했으나 $value / $error"
            } else null
        }
        if (failures.isNotEmpty()) fail(failures.joinToString("\n"))
    }

    @Test
    fun 문자열_치환_전부() {
        val cases = Fixtures.json("templates.json").cases()
        assertTrue(cases.size > 10, "치환 시험 건수")
        val failures = cases.mapNotNull { c ->
            val expect = c.getValue("expect")
            val scope = c["scope"].scope()
            val (value, error) = run { renderTemplate(c.getValue("text").jsonPrimitiveContent(), scope) }
            val want = expect.errorKind()
            if (want != null) {
                if (error != want) "${c.name()}: 오류 $want 를 기대했으나 $error / $value" else null
            } else if (error != null || value != expect.toValue()) {
                "${c.name()}: ${expect.toValue()} 를 기대했으나 $value / $error"
            } else null
        }
        if (failures.isNotEmpty()) fail(failures.joinToString("\n"))
    }

    @Test
    fun 정수는_소수점_없이_이어진다() {
        assertEquals(Value.Str("a3"), renderTemplate("a{{ 3 }}", emptyMap()))
    }
}

private fun kotlinx.serialization.json.JsonElement.jsonPrimitiveContent(): String =
    (this as kotlinx.serialization.json.JsonPrimitive).content

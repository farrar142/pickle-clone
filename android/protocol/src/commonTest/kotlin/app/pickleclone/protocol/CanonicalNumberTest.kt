package app.pickleclone.protocol

import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFails

class CanonicalNumberTest {
    private fun canonical(number: String) = canonicalJson(Json.parseToJsonElement(number))

    @Test
    fun 정수로_떨어지는_수는_정수_글자다() {
        val cases = mapOf(
            "0" to "0", "-0" to "0", "-0.0" to "0", "12" to "12", "-7" to "-7", "1.0" to "1", "1e3" to "1000", "12.50e1" to "125",
            "100e-2" to "1", "9007199254740991" to "9007199254740991", "-9007199254740991" to "-9007199254740991",
        )
        for ((input, expected) in cases) assertEquals(expected, canonical(input), input)
    }

    @Test
    fun 소수와_안전_범위_밖은_거부한다() {
        for (input in listOf("1.5", "1e-1", "9007199254740992", "-9007199254740992", "1e16", "1e9999")) assertFails(input) { canonical(input) }
    }

    @Test
    fun 자동화_값은_지수_꼴_없이_적는다() {
        val cases = mapOf(100.0 to "100", 12.5 to "12.5", 0.001 to "0.001", 1.0e-7 to "0.0000001", 1.5e10 to "15000000000", 1234567.89 to "1234567.89")
        for ((value, expected) in cases) assertEquals(expected, belowText(value), "$value")
    }
}

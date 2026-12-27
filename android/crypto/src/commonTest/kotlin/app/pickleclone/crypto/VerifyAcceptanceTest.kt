package app.pickleclone.crypto

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** `schema/fixtures/vault/verify.json` 의 받음·거절이 두 플랫폼에서 같다. */
class VerifyAcceptanceTest {
    @Test
    fun `서명 검증의 받음과 거절`() {
        val cases = Json.parseToJsonElement(VERIFY_JSON).jsonArray.map { it.jsonObject }
        val wrong = cases.withIndex().filter { (_, case) ->
            fun bytes(name: String) = case.getValue(name).jsonPrimitive.content.hexToByteArray()
            ed25519Verify(bytes("key"), bytes("message"), bytes("signature")) != case.getValue("accept").jsonPrimitive.boolean
        }
        assertEquals(emptyList(), wrong.map { it.index })
    }
}

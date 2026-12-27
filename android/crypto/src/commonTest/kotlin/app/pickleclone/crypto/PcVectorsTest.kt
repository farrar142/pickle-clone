package app.pickleclone.crypto

import kotlin.io.encoding.Base64
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** `protocol` 이 쓰는 연산(SHA-256·HMAC·Ed25519)을 `schema/fixtures/pc/vectors.json` 으로 본다. */
class PcVectorsTest {
    private val v = Json.parseToJsonElement(PC_JSON).jsonObject
    private val url = Base64.UrlSafe.withPadding(Base64.PaddingOption.ABSENT_OPTIONAL)
    private fun JsonObject.str(vararg path: String): String =
        path.fold(this as JsonElement) { node, key -> node.jsonObject.getValue(key) }.jsonPrimitive.content

    /** 벡터 안의 message·signature 짝 전부. */
    private fun signed(node: JsonElement): List<Pair<String, String>> = when (node) {
        is JsonObject -> {
            val own = if ("message" in node && "signature" in node) listOf(node.str("message") to node.str("signature")) else emptyList()
            own + node.values.flatMap(::signed)
        }
        is JsonArray -> node.flatMap(::signed)
        else -> emptyList()
    }

    @Test
    fun `PC 의 서명`() {
        val public = url.decode(v.str("keys", "pcPublicSpki")).also { assertEquals(44, it.size) }.copyOfRange(12, 44)
        val seed = url.decode(v.str("keys", "pcPrivatePkcs8")).also { assertEquals(48, it.size) }.copyOfRange(16, 48)
        assertContentEquals(public, ed25519Public(seed))
        // 64바이트가 아닌 것은 폰(P-256)의 서명이다.
        val byPc = signed(v).filter { url.decode(it.second).size == 64 }
        assertTrue(byPc.isNotEmpty())
        for ((message, signature) in byPc) {
            val bytes = message.encodeToByteArray()
            assertTrue(ed25519Verify(public, bytes, url.decode(signature)))
            assertEquals(signature, url.encode(ed25519Sign(seed, bytes)))
            assertFalse(ed25519Verify(public, bytes + 0, url.decode(signature)))
        }
    }

    @Test
    fun `연결 코드의 해시와 MAC`() {
        val p = v.getValue("pairing").jsonObject
        val code = p.str("code")
        assertEquals(p.str("codeHash"), url.encode(sha256("pickle.pc.v1.code\n$code".encodeToByteArray())))
        assertEquals(p.str("pcMac"), url.encode(hmacSha256(code.encodeToByteArray(), p.str("pcMacMessage").encodeToByteArray())))
        assertEquals(p.str("phoneMac"), url.encode(hmacSha256(code.encodeToByteArray(), p.str("phoneMacMessage").encodeToByteArray())))
    }

    @Test
    fun `입력 해시`() {
        for (approval in v.getValue("approvals").jsonArray.map { it.jsonObject }) {
            assertEquals(approval.str("statement", "inputHash"), url.encode(sha256(approval.str("canonicalInput").encodeToByteArray())))
        }
    }

    @Test
    fun `비교와 난수`() {
        assertTrue(constantTimeEquals(ByteArray(0), ByteArray(0)))
        assertFalse(constantTimeEquals(ByteArray(1), ByteArray(2)))
        assertEquals(16, randomBytes(16).size)
        assertFalse(constantTimeEquals(randomBytes(32), randomBytes(32)))
    }
}

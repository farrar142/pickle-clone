package app.pickleclone.vault

import kotlin.io.encoding.Base64
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertSame
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** 업스트림의 사례 묶음(스텁 인증서)으로 확인기가 같은 것을 받고 같은 까닭으로 거절하는지 본다. */
class AttestationTest {
    private val cases = parseJsonObject(CASES_JSON.encodeToByteArray(), "cases")
    private fun list(key: String) = cases[key]!!.jsonArray.map { it.jsonObject }
    private fun JsonObject.string(key: String) = this[key]!!.jsonPrimitive.content

    private val statementType: String by lazy {
        val payload = list("proofs").first()["proof"]!!.jsonObject["dsseEnvelope"]!!.jsonObject.string("payload")
        parseJsonObject(Base64.decode(payload), "cases").string("predicateType")
    }

    private fun trustJson(verifier: JsonObject): String {
        val values = cases["trust"]!!.jsonObject + mapOf(
            "env" to verifier["env"]!!, "log" to verifier["log"]!!, "format" to verifier["format"]!!,
            "statement_type" to JsonPrimitive(statementType),
        )
        return JsonObject(values).toString()
    }

    private val nodes by lazy { list("nodes") }
    private val trust by lazy { NodeTrust.parse(trustJson(nodes.first()["verifier"]!!.jsonObject)) }

    private fun info(material: JsonObject, node: String) = VaultNodeInfo(
        4, "nitro", node, "v0.0.0", material.string("document"),
        material["proof"]?.jsonObject, material["operator_signature"]?.jsonObject,
    )

    private fun verify(material: JsonObject, by: NodeTrust): VerifiedNode =
        NitroNodeVerifier(by).verifyNode(B64u.decode(material.string("document"))!!, material["proof"], material["operator_signature"])

    @Test
    fun 노드_사례마다_같은_조건에서_받거나_거절한다() {
        assertEquals(11, nodes.size)
        for (case in nodes) {
            val material = case["material"]!!.jsonObject
            val by = NodeTrust.parse(trustJson(case["verifier"]!!.jsonObject))
            val outcome = try {
                verify(material, by)
                ""
            } catch (e: NodeUnverified) {
                e.condition
            }
            assertEquals(case.string("condition"), outcome, case.string("name"))
        }
    }

    @Test
    fun 장부_기록_사례마다_같은_검사에서_거절한다() {
        for (case in list("proofs")) {
            val check = try {
                verifyProof(case["proof"], case.string("kind"), trust)
                0
            } catch (e: NodeUnverified) {
                e.check
            }
            assertEquals(case.string("check").toInt(), check, case.string("name"))
        }
    }

    @Test
    fun 운영자_승인_사례마다_같은_까닭으로_거절한다() {
        for (case in list("operator_signatures")) {
            val statement = case["statement"]!!.jsonObject
            val read = readReleaseStatement(statement, statement.string("kind"))!!
            val error = operatorSignatureError(case["operator_signature"], read, case.string("env"), trust)
            assertEquals(case.string("error"), error.orEmpty(), case.string("name"))
        }
    }

    @Test
    fun 확인한_노드는_문서가_같으면_기억하고_다른_플랫폼과_이름은_받지_않는다() {
        val material = nodes.first()["material"]!!.jsonObject
        val id = verify(material, trust).id
        val verifier = NitroNodeVerifier(trust)
        val first = verifier.verify(info(material, id))
        assertSame(first, verifier.verify(info(JsonObject(material - "proof"), id)))
        assertFailsWith<VaultCryptoException> { verifier.verify(info(material, "other")) }
        assertFailsWith<VaultCryptoException> { verifier.verify(info(material, id).copy(platform = "local")) }
    }

    @Test
    fun 문서의_서명을_바꾸면_거절한다() {
        val material = nodes.first()["material"]!!.jsonObject
        val document = B64u.decode(material.string("document"))!!
        document[document.size - 1] = (document[document.size - 1].toInt() xor 1).toByte()
        val e = assertFailsWith<NodeUnverified> { NitroNodeVerifier(trust).verifyNode(document, material["proof"], material["operator_signature"]) }
        assertEquals("attestation", e.condition)
    }

    @Test
    fun 빠진_값이_있는_설정은_읽지_않는다() {
        val values = parseJsonObject(trustJson(nodes.first()["verifier"]!!.jsonObject).encodeToByteArray(), "cases")
        for (key in values.keys) {
            assertFailsWith<VaultCryptoException>(key) { NodeTrust.parse(JsonObject(values - key).toString()) }
        }
        assertFailsWith<VaultCryptoException> { NodeTrust.parse(JsonObject(values + ("nitro_roots" to JsonArray(emptyList<JsonElement>()))).toString()) }
    }
}

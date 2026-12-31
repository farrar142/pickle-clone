package app.pickleclone.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64

/** `schema/fixtures/pc/vectors.json`(PC 프로그램·서버와 같은 것). 열쇠와 값은 시험용 가짜다. */
class PcSigningTest {
    private val v = Json.parseToJsonElement(File(System.getProperty("pickle.fixtures")!!, "pc/vectors.json").readText()).jsonObject
    private val keys = v.getValue("keys").jsonObject

    private fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.content
    private fun decode(s: String) = Base64.getUrlDecoder().decode(s)

    private fun verifies(publicKey: String, message: String, signature: String): Boolean =
        Signature.getInstance("SHA256withECDSA").run {
            initVerify(KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(decode(publicKey))))
            update(message.toByteArray())
            verify(decode(signature))
        }

    private val phone = object : PhoneKey {
        override val publicKey = keys.text("phonePublicSpki")
        override fun sign(text: String): String = Signature.getInstance("SHA256withECDSA").run {
            initSign(KeyFactory.getInstance("EC").generatePrivate(PKCS8EncodedKeySpec(decode(keys.text("phonePrivatePkcs8")))))
            update(text.toByteArray())
            base64Url(sign())
        }
    }

    @Test
    fun 승인_벡터의_해시와_서명할_글이_같고_서명을_검증한다() {
        for (e in v.getValue("approvals").jsonArray) {
            val o = e.jsonObject
            val input = o.getValue("input")
            val s = o.getValue("statement").jsonObject
            assertEquals(o.text("canonicalInput"), canonicalJson(input))
            assertEquals(s.text("inputHash"), inputHash(input))
            val statement = ApprovalStatement(
                s.text("pcId"), s.text("taskId"), s.getValue("seq").jsonPrimitive.long, s.text("tool"), inputHash(input),
                s.text("folder"), s.text("nonce"), s.getValue("expiresAt").jsonPrimitive.long,
                s["outside"]?.jsonPrimitive?.long,
                s["targets"]?.jsonArray?.map { t ->
                    val tab = t.jsonObject
                    PcTab(tab.getValue("tab").jsonPrimitive.long, tab.text("title"), tab.text("url"))
                },
            )
            val message = approvalMessage(statement)
            assertEquals(o.text("message"), message)
            assertTrue(verifies(phone.publicKey, message, o.text("signature")))
            assertTrue(verifies(phone.publicKey, message, phone.sign(message)))
            assertFalse(verifies(keys.text("otherPhonePublicSpki"), message, o.text("signature")))
            assertFalse(verifies(phone.publicKey, approvalMessage(statement.copy(inputHash = inputHash(JsonObject(emptyMap())) + "x")), o.text("signature")))
        }
    }

    @Test
    fun 바깥_글을_푸는_서명은_번호까지_담아_다른_글이다() {
        val statement = ApprovalStatement("pc-1", "task-1", 3, "pc_run", "hash", "folder", "nonce", 9)
        assertEquals("pickle.pc.v1.approve\n[\"pc-1\",\"task-1\",3,\"pc_run\",\"hash\",\"folder\",\"nonce\",9]", approvalMessage(statement))
        assertEquals("pickle.pc.v1.approve-release\n[\"pc-1\",\"task-1\",3,\"pc_run\",\"hash\",\"folder\",\"nonce\",9,100]", approvalMessage(statement.copy(outside = 100)))
        assertEquals("pickle.pc.v1.approve-secrets\n[\"pc-1\",\"task-1\",3,\"pc_run\",\"hash\",\"folder\",\"nonce\",9,null]", approvalMessage(statement.copy(secrets = true)))
    }

    @Test
    fun 상한_벡터() {
        val o = v.getValue("cap").jsonObject
        val cap = Json.decodeFromJsonElement(PcCap.serializer(), o.getValue("cap"))
        assertEquals(o.text("message"), capMessage(cap))
        assertTrue(verifies(phone.publicKey, capMessage(cap), o.text("signature")))
    }

    @Test
    fun 등록_벡터의_코드_해시와_HMAC() {
        val p = v.getValue("pairing").jsonObject
        val code = normalizePairCode(p.text("typed"))!!
        assertEquals(p.text("code"), code)
        assertEquals(p.text("codeHash"), pairCodeHash(code))
        val c = p.getValue("claim").jsonObject
        assertEquals(p.text("pcMacMessage"), pairPcMacMessage(c.text("pcPublicKey")))
        assertEquals(p.text("pcMac"), pairMac(code, pairPcMacMessage(c.text("pcPublicKey"))))
        val message = pairPhoneMacMessage(c.text("pcId"), c.text("pcPublicKey"), c.text("phonePublicKey"), c.text("userId"), c.text("displayName"))
        assertEquals(p.text("phoneMacMessage"), message)
        assertEquals(p.text("phoneMac"), pairMac(code, message))
        assertNull(normalizePairCode("FAKEPAXRCXDE234"))
        assertNull(normalizePairCode("FAKEPAXRCXDE234O"))
    }
}

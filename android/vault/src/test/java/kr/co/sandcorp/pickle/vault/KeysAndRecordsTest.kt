package kr.co.sandcorp.pickle.vault

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class KeysAndRecordsTest {
    private val vectors = Vectors.upstream
    private val keys = vectors.at("keys")

    @Test
    fun `base64url 은 한 가지 표기만 푼다`() {
        for (case in vectors.list("encoding", "b64u")) {
            val decoded = B64u.decode(case.str("text"))
            if (case["hex"] == JsonNull) assertNull(case.str("text"), decoded) else assertEquals(case.str("hex"), hex(decoded!!))
        }
    }

    @Test
    fun `MK 에서 업스트림과 같은 키가 나온다`() {
        AccountKeys.derive(bytes(keys.str("master_key"))).use {
            assertEquals(keys.str("sign_pk"), it.signPk)
            assertEquals(keys.str("log_pk"), it.logPk)
            assertEquals(keys.str("key_id"), it.keyId)
            assertEquals(keys.str("user_key"), B64u.encode(it.userKeyBytes()))
            assertEquals(keys.str("name_key"), B64u.encode(it.nameKey()))
            assertEquals(keys.str("log_private"), B64u.encode(it.logPrivateKey()))
        }
    }

    @Test
    fun `지운 키는 쓸 수 없다`() {
        val account = AccountKeys.derive(bytes(keys.str("master_key")))
        account.close()
        assertThrows(IllegalStateException::class.java) { account.userKeyBytes() }
    }

    @Test
    fun `기록을 업스트림과 같은 바이트로 만들고 연다`() {
        val cases = vectors.list("record", "cases") + vectors.at("vault_secret", "record") as kotlinx.serialization.json.JsonObject
        for (case in cases) {
            val expected = Json.decodeFromJsonElement<VaultRecord>(case.at("record"))
            val userKey = bytes(case.str("user_key"))
            val made = Records.seal(
                userKey, case.str("key_id"), case.str("user_id"), case.str("kind"),
                bytes(case.str("plaintext")), case.str("provider"), bytes(case.str("id")), bytes(case.str("nonce")),
            )
            assertEquals(case.str("name"), expected, made)
            assertArrayEquals(bytes(case.str("plaintext")), Records.open(userKey, expected))
        }
    }

    @Test
    fun `모든 종류를 만들고 연다`() {
        AccountKeys.derive(AccountKeys.newMasterKey()).use { account ->
            for (kind in RecordKind.entries) {
                val record = Records.seal(account, "user-fake", kind, "fake-plaintext".toByteArray())
                assertEquals("fake-plaintext", Records.open(account, record).toString(Charsets.UTF_8))
                assertEquals(kind.wire, record.kind)
                assertFalse(record.toString().contains("fake-plaintext"))
            }
        }
    }

    @Test
    fun `거절할 기록은 같은 코드로 거절한다`() {
        val userKey = bytes(vectors.list("record", "cases").first().str("user_key"))
        for (case in vectors.list("record", "refused")) {
            val error = assertThrows(case.str("name"), Exception::class.java) {
                Records.open(userKey, Json.decodeFromJsonElement<VaultRecord>(case.at("record")))
            }
            // 필드가 빠진 기록은 읽는 단계에서 거절된다.
            if (error is VaultCryptoException) assertEquals(case.str("name"), case.str("code"), error.code)
        }
    }

    @Test
    fun `이름·장소 문법이 업스트림과 같다`() {
        val secret = vectors.at("vault_secret")
        for (case in secret.list("names")) assertEquals(case.str("text"), case.str("valid").toBoolean(), VaultValues.isName(case.str("text")))
        for (case in secret.list("hosts")) assertEquals(case.str("text"), case.str("valid").toBoolean(), VaultValues.isHost(case.str("text")))
        for (case in secret.list("phones")) assertEquals(case.str("text"), case.str("valid").toBoolean(), VaultValues.isPhone(case.str("text")))
        for (case in secret.list("reaches")) {
            assertEquals(case.at("sites").toString(), case.str("valid").toBoolean(), VaultValues.readSites(case.at("sites")) != null)
        }
        for (case in secret.list("values")) {
            assertEquals(case.str("stored").toBoolean(), VaultValues.isStoredValue(case.str("value")))
            assertEquals(case.str("one_time").toBoolean(), VaultValues.isOneTimeValue(case.str("value")))
        }
    }

    @Test
    fun `비밀 정보의 평문을 읽고 거절한다`() {
        for (case in vectors.list("vault_secret", "plaintexts")) {
            val plaintext = case.str("plaintext_text").toByteArray()
            if (case.str("valid").toBoolean()) {
                val read = VaultValues.readNamedSecret(plaintext)
                assertEquals(case.str("read", "name"), read.name)
                assertEquals(case.str("read", "value"), read.value)
                assertEquals(case.str("read", "source"), read.source)
                assertEquals(VaultValues.readSites(case.at("read", "sites")), read.sites)
            } else {
                assertThrows(case.str("name"), VaultCryptoException::class.java) { VaultValues.readNamedSecret(plaintext) }
            }
        }
    }

    @Test
    fun `평문 길이를 업스트림의 단계에 맞춘다`() {
        for (case in vectors.list("vault_secret", "padding")) {
            val value = "x".repeat(case.str("value_bytes").toInt())
            val plaintext = VaultValues.secretPlaintext(value, case.str("name"), Sites.Places(case.strings("sites")))
            assertEquals(case.str("padded_bytes").toInt(), plaintext.size)
            assertEquals(value, VaultValues.readNamedSecret(plaintext).value)
        }
    }

    @Test
    fun `앱이 만드는 평문은 업스트림의 모양이다`() {
        assertEquals("""{"value":"fake-password"}""", VaultValues.valuePlaintext("fake-password").toString(Charsets.UTF_8))
        val card = VaultValues.cardPlaintext("0000111122223333", "000")
        assertEquals("""{"number":"0000111122223333","cvc":"000"}""", card.toString(Charsets.UTF_8))
        assertEquals("000", VaultValues.readMember(card, "cvc"))
        val secret = VaultValues.secretPlaintext("fake-value", "SECRET_FAKE", Sites.Places(listOf("shop.example"))).toString(Charsets.UTF_8)
        assertTrue(secret.startsWith("""{"value":"fake-value","name":"SECRET_FAKE","sites":["shop.example"],"source":"device","pad":".."""))
        assertEquals(1, vectors.at("vault_secret", "pad_steps").jsonArray.count { it.jsonPrimitive.content == "12272" })
    }
}

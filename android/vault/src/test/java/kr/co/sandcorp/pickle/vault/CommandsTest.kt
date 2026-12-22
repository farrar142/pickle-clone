package kr.co.sandcorp.pickle.vault

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class CommandsTest {
    private val vectors = Vectors.upstream
    private val command = vectors.at("command")
    private val account = AccountKeys.derive(bytes(command.str("master_key")))
    private val node = VerifiedNode(command.str("node"), bytes(command.str("node")), bytes(command.str("node_seal")))

    private fun setting(json: kotlinx.serialization.json.JsonElement): Setting? =
        if (json == JsonNull) null else Setting.from(json.jsonObject)!!

    private fun commandOf(payload: JsonObject): Command = when (payload.str("type")) {
        "renew" -> Command.Renew
        "set" -> Command.Set(setting(payload.at("seen")), payload.str("days").toInt(), payload.str("first_gen").toLong())
        "off" -> Command.Off(payload.str("first_gen").toLong())
        else -> Command.Deposit(
            payload.str("one_time", "id"),
            payload.str("one_time", "name"),
            VaultValues.readSites(payload.at("one_time", "sites"))!!,
            payload.str("one_time", "value"),
        )
    }

    @Test
    fun `명령을 업스트림과 같은 바이트로 쓰고 서명하고 봉인한다`() {
        val cases = command.list("cases")
        assertEquals(setOf("renew", "set", "off", "deposit"), cases.map { it.str("command") }.toSet())
        for (case in cases) {
            val stated = Json.parseToJsonElement(case.str("payload_text")).jsonObject
            val built = commandOf(stated)
            val nonce = bytes(stated.str("nonce"))
            val payload = Commands.payload(account, node.id, command.str("user_id"), command.str("challenge"), built, nonce)
            assertEquals(case.str("payload_text"), payload.toString(Charsets.UTF_8))
            assertEquals(case.str("signed_text"), Commands.signedBytes(account, payload).toString(Charsets.UTF_8))
            val sent = Commands.seal(
                account, node, command.str("user_id"), command.str("challenge"), built, nonce, bytes(case.str("hpke_seed")),
            )
            assertEquals(Json.decodeFromJsonElement<CommandEnvelope>(case.at("envelope")), sent.envelope)
        }
    }

    @Test
    fun `기간과 맡길 값의 형식이 틀리면 봉인하지 않는다`() {
        val bad = listOf(
            Command.Set(null, 31),
            Command.Deposit("short", "ONCE_FAKE", Sites.Everywhere, "fake-value"),
        ) + vectors.list("one_time", "cases").filter { it.str("valid") == "false" }.mapNotNull { case ->
            val one = case.at("one_time").jsonObject
            val sites = one["sites"]?.let(VaultValues::readSites) ?: return@mapNotNull null
            Command.Deposit(one.str("id"), one.str("name"), sites, one["value"]?.let { case.str("one_time", "value") }.orEmpty())
        }
        for (item in bad) {
            assertThrows(IllegalArgumentException::class.java) { Commands.seal(account, node, "user-fake", "fake", item) }
        }
    }

    private fun sent(type: String, nonce: String, keyId: String = account.keyId, from: VerifiedNode = node) =
        SentCommand(CommandEnvelope(4, from.id, "", ""), type, nonce, keyId, from)

    @Test
    fun `노드가 서명한 답만 읽는다`() {
        for (case in vectors.list("reply", "cases")) {
            val signed = Json.decodeFromJsonElement<SignedMessage>(case.at("signed"))
            val expected = case.at("reply")
            val reply = sent(expected.str("command"), expected.str("nonce"), expected.str("key_id")).openReply(signed)
            assertEquals(expected.str("ok").toBoolean(), reply.ok)
            assertEquals(expected.str("code"), reply.code)
            assertEquals(setting(expected.at("setting")), reply.setting)
            assertEquals(expected.str("deadline_ms").toLong(), reply.deadlineMs)
        }
    }

    @Test
    fun `서명·nonce·종류·키·노드가 다른 답은 거절한다`() {
        val case = vectors.list("reply", "cases").first()
        val signed = Json.decodeFromJsonElement<SignedMessage>(case.at("signed"))
        val nonce = case.str("reply", "nonce")
        val keyId = case.str("reply", "key_id")
        val tampered = bytes(signed.body).also { it[10] = (it[10] + 1).toByte() }
        val otherNode = VerifiedNode(B64u.encode(ByteArray(32) { 1 }), ed25519Public(ByteArray(32) { 1 }), node.sealPublic)
        assertThrows(VaultCryptoException::class.java) { sent("renew", nonce, keyId).openReply(signed.copy(body = B64u.encode(tampered))) }
        assertThrows(VaultCryptoException::class.java) { sent("renew", "AAAAAAAAAAAAAAAAAAAAAA", keyId).openReply(signed) }
        assertThrows(VaultCryptoException::class.java) { sent("off", nonce, keyId).openReply(signed) }
        assertThrows(VaultCryptoException::class.java) { sent("renew", nonce, "0000000000000000").openReply(signed) }
        assertThrows(VaultCryptoException::class.java) { sent("renew", nonce, keyId, otherNode).openReply(signed) }
    }

    @Test
    fun `목록 요청을 업스트림과 같은 바이트로 서명한다`() {
        for (case in vectors.list("list", "cases")) {
            val request = case.at("request")
            val made = ListRequests.sign(
                account,
                LogFamily.entries.first { it.wire == request.str("family") },
                request.str("after"),
                request.str("until_ms").toLong(),
                request.str("max_names").toInt(),
                request.str("sift").toBoolean(),
                bytes(request.str("nonce")),
            )
            assertEquals(Json.decodeFromJsonElement<SignedMessage>(request.at("signed")), made.request)
        }
    }

    @Test
    fun `local 문서에서 노드 id 와 봉인 공개키를 읽는다`() {
        val binding = vectors.at("binding")
        val document = binding.str("local_document_text").toByteArray()
        val info = VaultNodeInfo(4, "local", binding.str("node"), "fake-release", B64u.encode(document))
        val verified = LocalNodeVerifier().verify(info)
        assertEquals(binding.str("node"), verified.id)
        assertEquals(binding.str("seal"), B64u.encode(verified.sealPublic))
        assertThrows(VaultCryptoException::class.java) { LocalNodeVerifier().verify(info.copy(platform = "nitro")) }
        assertThrows(VaultCryptoException::class.java) { LocalNodeVerifier().verify(info.copy(node = node.id.reversed())) }
        for (case in binding.list("refused")) {
            assertThrows(case.str("name"), VaultCryptoException::class.java) {
                LocalNodeVerifier().readBinding(case.str("binding_text").toByteArray())
            }
        }
    }

    @Test
    fun `서버와 같은 bind 바이트와 서명을 낸다`() {
        val seed = Vectors.bind.str("seed").chunked(2).map { it.toInt(16).toByte() }.toByteArray()
        assertEquals(Vectors.bind.str("signPk"), B64u.encode(ed25519Public(seed)))
        for (case in Vectors.bind.list("cases")) {
            val input = case.at("input")
            val message = when (case.str("type")) {
                "item" -> Bind.itemBytes(input.str("userId"), input.strings("recordIds"), input.strings("sites"), input.str("allowPlain").toBoolean())
                "cardSite" -> Bind.cardSiteBytes(input.str("userId"), input.str("recordId"), input.strings("chain"))
                else -> Bind.keyProofBytes(input.str("userId"), input.str("challenge"), input.str("signPk"), input.str("logPk"))
            }
            assertEquals(case.str("name"), case.str("message"), message.toString(Charsets.UTF_8))
            assertEquals(case.str("name"), case.str("signature"), B64u.encode(ed25519Sign(seed, message)))
        }
    }

    @Test
    fun `bind 는 계정 키로 앞말 없이 서명한다`() {
        val signature = Bind.item(account, "user-fake", listOf("fake-record"), listOf("shop.example"), false)
        val message = Bind.itemBytes("user-fake", listOf("fake-record"), listOf("shop.example"), false)
        assertEquals(true, ed25519Verify(bytes(account.signPk), message, bytes(signature)))
        assertNull(B64u.decode("$signature="))
    }
}

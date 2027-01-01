package app.pickleclone

import kotlinx.serialization.json.Json
import org.junit.Assert.assertThrows
import app.pickleclone.vault.nodeVerifier
import app.pickleclone.vault.LocalNodeVerifier
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import app.pickleclone.protocol.WireJson
import app.pickleclone.vault.AccountKeys
import app.pickleclone.vault.KeyState
import app.pickleclone.vault.PENDING_KEY_MS
import app.pickleclone.vault.Records
import app.pickleclone.vault.VaultError
import app.pickleclone.vault.VaultItemView
import app.pickleclone.vault.VaultRecord
import app.pickleclone.vault.VaultResult
import app.pickleclone.vault.VaultValues
import app.pickleclone.vault.siteOf
import app.pickleclone.vault.CardInput
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VaultTest {
    private val server = FakeServer()
    private val node = FakeVault(server)
    private var clock = 1_000L
    private val vault = node.vault(Harness(server)) { clock }

    @After
    fun down() = server.shutdown()

    private fun keyState() = runBlocking { (vault.status() as VaultResult.Ok).value.key }

    private fun deviceKeys() = AccountKeys.derive(node.keyStore.keys.getValue(FakeVault.USER).copyOf())

    private fun record(json: kotlinx.serialization.json.JsonElement) = WireJson.decodeFromString<VaultRecord>(json.toString())

    private fun seen() = node.commands.last().getValue("seen")

    @Test
    fun 노드_확인_값이_없으면_개발_노드이고_읽지_못하면_받지_않는다() {
        assertTrue(nodeVerifier("") is LocalNodeVerifier)
        assertThrows(Exception::class.java) { nodeVerifier("!!") }
        assertThrows(Exception::class.java) { nodeVerifier("e30") }
    }

    @Test
    fun 키_상태는_서버_키와_기기_키를_맞춰_본다() {
        assertEquals(KeyState.NoServerKey, keyState())
        assertNull(runBlocking { vault.createKey() })
        assertEquals(KeyState.Ready, keyState())

        val mine = node.keyStore.keys.remove(FakeVault.USER)!!
        assertEquals(KeyState.Mismatch, keyState())
        node.keyStore.keys[FakeVault.USER] = AccountKeys.newMasterKey()
        assertEquals(KeyState.Mismatch, keyState())
        node.keyStore.keys[FakeVault.USER] = mine
        assertEquals(KeyState.Ready, keyState())
    }

    @Test
    fun 키를_만들면_소유_증명을_올리고_30일로_켠다() {
        assertNull(runBlocking { vault.createKey() })

        val sent = node.sent("POST", "/v1/vault/key").single()
        val signPk = sent.getValue("signPk").jsonPrimitive.content
        val logPk = sent.getValue("logPk").jsonPrimitive.content
        val message = "pickle.vault.v1.register\n[\"${FakeVault.USER}\",\"fake-challenge\",\"$signPk\",\"$logPk\"]"
        assertTrue(verifies(signPk, message.toByteArray(), sent.getValue("proof").jsonPrimitive.content))
        assertEquals(listOf("set"), node.types)
        assertEquals("30", node.commands[0].getValue("days").jsonPrimitive.content)
        assertEquals(JsonNull, seen())
    }

    @Test
    fun 기기에_키를_저장하지_못하면_서버에_올리지_않고_다시_해_볼_수_있다() {
        node.keyStore.broken = true
        assertEquals(VaultError.Device, runBlocking { vault.createKey() })
        assertEquals(0, server.count("/v1/vault/key"))

        node.keyStore.broken = false
        assertNull(runBlocking { vault.createKey() })
        assertEquals(KeyState.Ready, keyState())
    }

    @Test
    fun 앱을_열면_설정_기록이_있을_때는_renew_만_보낸다() {
        runBlocking {
            vault.createKey()
            node.commands.clear()
            assertNull(vault.keepAccess())
            assertEquals(listOf("renew"), node.types)

            // 등록 뒤 set 전에 끊긴 경우
            node.settings.clear()
            node.commands.clear()
            assertNull(vault.keepAccess())
            assertEquals(listOf("set"), node.types)
            assertEquals(JsonNull, seen())
        }
    }

    @Test
    fun 키가_없는_기기는_앱을_열어도_명령을_보내지_않는다() {
        runBlocking { assertEquals(VaultError.NoKey, vault.keepAccess()) }
        assertTrue(node.commands.isEmpty())
    }

    @Test
    fun set_은_지금_설정을_붙이고_바뀌었으면_다시_읽어_한_번_더_한다() {
        runBlocking {
            vault.createKey()
            node.commands.clear()
            node.changed = 1
            assertNull(vault.turnOn())
            assertEquals(listOf("set", "set"), node.types)
            assertEquals("on", seen().jsonObject.getValue("state").jsonPrimitive.content)

            node.changed = 2
            node.commands.clear()
            assertEquals(VaultError.Failed, vault.turnOn())
            assertEquals(2, node.commands.size)
        }
    }

    @Test
    fun 꺼진_접근은_기간을_바꿔도_다시_켜지_않는다() {
        runBlocking {
            vault.createKey()
            vault.turnOff()
            node.commands.clear()
            assertEquals(VaultError.AccessOff, vault.setDays(10))
            assertTrue(node.commands.isEmpty())

            // 켜진 것을 읽은 뒤 다른 기기가 끈 경우
            vault.turnOn()
            node.commands.clear()
            node.changed = 1
            node.onRefused = { node.off() }
            assertEquals(VaultError.AccessOff, vault.setDays(10))
            assertEquals(listOf("set"), node.types)
        }
    }

    @Test
    fun 처음_켜기는_그_사이에_꺼졌으면_다시_보내지_않는다() {
        runBlocking {
            vault.createKey()
            node.settings.clear()
            node.commands.clear()
            node.changed = 1
            node.onRefused = { node.off() }
            assertNull(vault.keepAccess())
            assertEquals(listOf("set"), node.types)
        }
    }

    @Test
    fun 답이_끊긴_더하기를_다시_누르면_같은_기록을_보낸다() {
        runBlocking {
            vault.createKey()
            node.dropAdd = true
            assertTrue(vault.saveInfo("가짜 주소", "fake-value-000") != null)
            node.dropAdd = false
            assertNull(vault.saveInfo("가짜 주소", "fake-value-000"))
            assertNull(vault.saveInfo("가짜 주소", "fake-value-000"))
        }
        val ids = server.requests.filter { it.path == "/v1/vault/items" }.map {
            Json.parseToJsonElement(it.body.clone().readUtf8()).jsonObject.getValue("record").jsonObject.getValue("id").jsonPrimitive.content
        }
        // 끊긴 요청은 HTTP 클라이언트가 스스로 다시 보낼 수 있어 횟수는 세지 않는다.
        assertEquals(1, ids.dropLast(1).distinct().size)
        // 답을 받은 뒤의 더하기는 새 항목이다.
        assertTrue(ids.last() != ids.first())
    }

    @Test
    fun 로그인을_저장하면_암호문과_사이트_서명만_올라간다() {
        runBlocking {
            vault.createKey()
            assertNull(vault.saveLogin("req-1", "www.shop.example", "fake-user@example.test", "fake-password-000"))
        }
        val raw = server.requests.single { it.path == "/v1/vault/requests/req-1/complete" }.body.clone().readUtf8()
        assertFalse(raw.contains("fake-password-000"))
        val body = node.sent("POST", "/v1/vault/requests/req-1/complete").single()
        assertEquals(setOf("kind", "record", "bind", "site", "username"), body.keys)
        assertEquals("shop.example", body.getValue("site").jsonPrimitive.content)
        val record = record(body.getValue("record"))
        deviceKeys().use { keys ->
            val named = VaultValues.readNamedSecret(Records.open(keys, record))
            assertEquals("fake-password-000", named.value)
            assertTrue(named.name.matches(Regex("LOGIN_[A-Z0-9]{8}")))
            val bound = "pickle.vault.v1.item\n[\"${FakeVault.USER}\",[\"${record.id}\"],[\"shop.example\"],false]"
            assertTrue(verifies(keys.signPk, bound.toByteArray(), body.getValue("bind").jsonPrimitive.content))
        }
    }

    @Test
    fun 같은_로그인을_카드에서_고치면_2단계_키를_이어_쓰고_다른_아이디는_새_항목이다() {
        runBlocking {
            vault.createKey()
            vault.saveLogin("req-1", "shop.example", "fake-user", "fake-password-000")
            val first = record(node.sent("POST", "/v1/vault/requests/req-1/complete").single().getValue("record"))
            vault.updateLogin(VaultItemView("item-1", first.key_id, "login", site = "shop.example", username = "fake-user", record = first), "fake-user", "", "jbsw y3dp ehpk 3pxp")
            val totp = record(node.sent("PUT", "/v1/vault/items/item-1").single().getValue("totpRecord"))
            node.items = WireJson.encodeToString(listOf(VaultItemView("item-1", first.key_id, "login", site = "shop.example", username = "fake-user", hasTotp = true, record = first, totpRecord = totp)))

            assertNull(vault.saveLogin("req-2", "www.shop.example", " fake-user ", "fake-password-111"))
            val same = node.sent("POST", "/v1/vault/requests/req-2/complete").single()
            assertEquals(totp, record(same.getValue("totpRecord")))
            val saved = record(same.getValue("record"))
            deviceKeys().use { keys ->
                assertEquals(VaultValues.readNamedSecret(Records.open(keys, first)).name, VaultValues.readNamedSecret(Records.open(keys, saved)).name)
                val bound = "pickle.vault.v1.item\n[\"${FakeVault.USER}\",[\"${saved.id}\",\"${totp.id}\"],[\"shop.example\"],false]"
                assertTrue(verifies(keys.signPk, bound.toByteArray(), same.getValue("bind").jsonPrimitive.content))
            }

            assertNull(vault.saveLogin("req-3", "shop.example", "fake-user-2", "fake-password-111"))
            assertFalse("totpRecord" in node.sent("POST", "/v1/vault/requests/req-3/complete").single().keys)
        }
    }

    @Test
    fun 로그인을_바꾸면_비운_비밀번호는_그대로고_2단계_키가_더해진다() {
        runBlocking {
            vault.createKey()
            vault.saveLogin("req-1", "shop.example", "fake-user", "fake-password-000")
            val first = record(node.sent("POST", "/v1/vault/requests/req-1/complete").single().getValue("record"))
            val item = VaultItemView("item-1", first.key_id, "login", site = "shop.example", username = "fake-user", record = first)

            assertNull(vault.updateLogin(item, "fake-user-2", "", "jbsw y3dp ehpk 3pxp"))
            val kept = node.sent("PUT", "/v1/vault/items/item-1").last()
            assertEquals(first, record(kept.getValue("record")))
            deviceKeys().use { keys ->
                assertEquals("JBSWY3DPEHPK3PXP", VaultValues.readMember(Records.open(keys, record(kept.getValue("totpRecord"))), "value"))
            }

            assertNull(vault.updateLogin(item, "fake-user", "fake-password-111", ""))
            val replaced = record(node.sent("PUT", "/v1/vault/items/item-1").last().getValue("record"))
            deviceKeys().use { keys ->
                val next = VaultValues.readNamedSecret(Records.open(keys, replaced))
                assertEquals("fake-password-111", next.value)
                assertEquals(VaultValues.readNamedSecret(Records.open(keys, first)).name, next.name)
            }
            assertEquals(VaultError.Invalid, vault.updateLogin(item, "fake-user", "", "not base32!"))
        }
    }

    @Test
    fun 다시_로그인하고_돌아오면_키_설정_화면이_이어서_만든다() {
        runBlocking {
            vault.createKey()
            vault.rememberNewKey()
            clock += PENDING_KEY_MS
            vault.onForeground()
        }
        assertTrue(vault.setupOpen.value)
        assertTrue(vault.takeResume())
        assertFalse(vault.takeResume())
    }

    @Test
    fun 오래된_확인은_잊는다() {
        runBlocking {
            vault.createKey()
            vault.rememberNewKey()
            clock += PENDING_KEY_MS + 1
            vault.onForeground()
        }
        assertFalse(vault.setupOpen.value)
        assertNull(node.pending.pending)
    }

    @Test
    fun 새로_로그인한_세션이_아니면_Reauth() {
        node.keyError = "reauth_required"
        assertEquals(VaultError.Reauth, runBlocking { vault.createKey() })
    }

    @Test
    fun 저장할_수_없는_카드와_사이트는_서버에_가지_않는다() {
        runBlocking {
            vault.createKey()
            assertEquals(VaultError.Invalid, vault.saveCard(null, CardInput("4111111111111112", "12/30", "000", "FAKE")))
            assertEquals(VaultError.Invalid, vault.saveCard(null, CardInput("4111111111111111", "13/30", "000", "FAKE")))
            assertEquals(VaultError.Invalid, vault.saveSecret(null, "가짜", "fake-secret-000", listOf("192.0.2.1"), false))
            assertEquals(VaultError.Failed, vault.confirmCardSite("req-1", "rec-fake-0001", listOf("shóp.example")))
        }
        assertEquals(0, server.requests.count { it.path!!.contains("items") || it.path!!.contains("requests") })
        assertNull(siteOf("localhost"))
        assertTrue(siteOf("https://WWW.가.example/a?b")!!.matches(Regex("xn--[a-z0-9]+\\.example")))
    }
}


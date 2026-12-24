package kr.co.sandcorp.pickle.protocol

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val DAY = 24L * 60 * 60 * 1000
private const val CODE = "FAKEPAXRCXDE2345"

class PcLinksTest {
    private class Server(var pcCode: String = CODE) : PcsService {
        val pcs = mutableListOf<PcView>()
        val caps = mutableListOf<SignedPcCap>()
        var confirmed: PcPairConfirm? = null
        var confirmResult: ApiResult<Unit> = ApiResult.Ok(Unit)
        var capResult: ApiResult<Unit> = ApiResult.Ok(Unit)

        override suspend fun list() = ApiResult.Ok(pcs.toList())
        override suspend fun lookup(codeHash: String): ApiResult<PcPairFound> =
            if (codeHash != pairCodeHash(CODE)) ApiResult.Failure(404, ApiErrorBody("pair_not_found", "없음"))
            else ApiResult.Ok(PcPairFound("pc-1", "PCKEY", pairMac(pcCode, pairPcMacMessage("PCKEY")), "user-1"))

        override suspend fun confirm(request: PcPairConfirm): ApiResult<Unit> {
            confirmed = request
            if (confirmResult is ApiResult.Ok) pcs += PcView(request.pcId, request.name, "PCKEY", online = true)
            return confirmResult
        }

        override suspend fun rename(id: String, name: String): ApiResult<Unit> = ApiResult.Ok(Unit)
        override suspend fun setCap(id: String, cap: SignedPcCap): ApiResult<Unit> = capResult.also { if (it is ApiResult.Ok) caps += cap }
        override suspend fun delete(id: String): ApiResult<Unit> = ApiResult.Ok(Unit).also { pcs.removeAll { it.id == id } }

        val approved = mutableListOf<Triple<String, String, String>>()
        var approveResult: ApiResult<Unit> = ApiResult.Ok(Unit)
        val stopped = mutableListOf<String>()
        var stopResult: ApiResult<Unit> = ApiResult.Ok(Unit)

        override suspend fun approve(requestId: String, nonce: String, signature: String) = approveResult.also { approved += Triple(requestId, nonce, signature) }
        override suspend fun commands(id: String) = ApiResult.Ok(emptyList<PcCommand>())
        override suspend fun taskOf(cardId: String) = ApiResult.Ok("task-of-$cardId")
        override suspend fun stop(taskId: String) = stopResult.also { stopped += taskId }
    }

    private class Memory : PcStore {
        val map = mutableMapOf<String, PcRecord>()
        override fun get(id: String) = map[id]
        override fun put(record: PcRecord) { map[record.id] = record }
        override fun remove(id: String) { map.remove(id) }
        override fun isEmpty() = map.isEmpty()
    }

    private class Key(override val publicKey: String = "PHONE") : PhoneKey {
        override fun sign(text: String) = "sig:$publicKey"
    }

    private var now = 1_000_000L
    private val server = Server()
    private val store = Memory()
    private val links = PcLinks(server, Key(), store, { "시험 사용자" }) { now }

    private suspend fun added() = assertEquals(PcAdd.Added("pc-1"), links.add("fake-paxr-cxde-2345", "거실"))

    @Test
    fun 등록하면_폰_증명과_매번_상한을_보내고_이름과_PC_열쇠를_저장한다() = runTest {
        added()
        val sent = server.confirmed!!
        assertEquals(pairMac(CODE, pairPhoneMacMessage("pc-1", "PCKEY", "PHONE", "user-1", "시험 사용자")), sent.phoneMac)
        assertEquals(PcCap("pc-1", "user-1", "ask_always", 1, now), sent.cap.cap)
        assertEquals("거실" to "PCKEY", store.map.getValue("pc-1").let { it.name to it.pcPublicKey })
        assertEquals("거실", (links.list() as ApiResult.Ok).value.single().name)
    }

    @Test
    fun PC_의_HMAC_이_틀리면_아무것도_보내지_않고_저장하지_않는다() = runTest {
        server.pcCode = "ANOTHERCODE23456"
        assertEquals(PcAdd.NotVerified, links.add(CODE, "거실"))
        assertNull(server.confirmed)
        assertTrue(store.map.isEmpty())
    }

    @Test
    fun 승인은_받은_입력의_해시에_서명하고_다시_보낼_때_같은_서명을_쓴다() = runTest {
        var signed = 0
        val signing = PcLinks(server, object : PhoneKey {
            override val publicKey = "PHONE"
            override fun sign(text: String) = "${++signed}:$text"
        }, store, { "시험 사용자" })
        val input = JsonObject(mapOf("command" to JsonPrimitive("ls")))
        val statement = ApprovalStatement("pc-1", "task-1", 3, "pc_run", "서버가 준 값", "f", "nonce-1", 9)
        server.approveResult = ApiResult.NetworkError(java.io.IOException())
        signing.approve("req-1", statement, input)
        server.approveResult = ApiResult.Ok(Unit)
        signing.approve("req-1", statement, input)
        assertEquals(1, signed)
        assertEquals(Triple("req-1", "nonce-1", "1:" + approvalMessage(statement.copy(inputHash = inputHash(input)))), server.approved.last())
        assertEquals(server.approved.first(), server.approved.last())
    }

    @Test
    fun 멈추기는_카드의_작업에_보내고_이미_끝난_작업은_멈춘_것이다() = runTest {
        assertTrue(links.stop("card-1"))
        server.stopResult = ApiResult.Failure(409, ApiErrorBody("task_not_running"))
        assertTrue(links.stop("card-1"))
        server.stopResult = ApiResult.Failure(404, ApiErrorBody("not_found"))
        assertFalse(links.stop("card-1"))
        assertEquals(List(3) { "task-of-card-1" }, server.stopped)
    }

    @Test
    fun 서버가_거절하면_저장한_것을_지운다() = runTest {
        server.confirmResult = ApiResult.Failure(409, ApiErrorBody("name_taken", "같은 이름"))
        assertEquals("name_taken", (links.add(CODE, "거실") as PcAdd.Refused).error?.code)
        assertTrue(store.map.isEmpty())
    }

    @Test
    fun 올리기는_확인_뒤에만_낮추기는_바로_서명한다() = runTest {
        added()
        val raise = links.sync("ask_when_needed")
        assertEquals(listOf("pc-1"), raise.map { it.view.id })
        assertTrue(server.caps.isEmpty())

        assertTrue(links.raise(raise, "ask_when_needed"))
        assertEquals("ask_when_needed" to 2L, server.caps.single().cap.let { it.level to it.serial })
        assertTrue(links.sync("ask_when_needed").isEmpty())

        assertTrue(links.sync("ask_irreversible").isEmpty())
        assertEquals("ask_irreversible" to 3L, server.caps.last().cap.let { it.level to it.serial })
    }

    @Test
    fun 닫은_수준은_다시_묻지_않고_다른_수준이면_다시_묻는다() = runTest {
        added()
        links.decline(links.sync("ask_irreversible"), "ask_irreversible")
        assertTrue(links.sync("ask_irreversible").isEmpty())
        assertEquals(1, links.sync("ask_when_needed").size)
        assertTrue(links.sync("ask_always").isEmpty())
        assertEquals(1, links.sync("ask_irreversible").size)
    }

    @Test
    fun 만료_7일_전부터_같은_수준을_다시_서명한다() = runTest {
        added()
        now += 23 * DAY - 1
        links.sync("ask_always")
        assertTrue(server.caps.isEmpty())
        now += 1
        links.sync("ask_always")
        assertEquals(PcCap("pc-1", "user-1", "ask_always", 2, now), server.caps.single().cap)
    }

    @Test
    fun 못_보낸_낮춤은_다음에_다시_한다() = runTest {
        added()
        links.raise(links.sync("ask_when_needed"), "ask_when_needed")
        server.capResult = ApiResult.NetworkError(java.io.IOException())
        links.sync("ask_always")
        assertEquals("ask_when_needed", store.map.getValue("pc-1").level)
        server.capResult = ApiResult.Ok(Unit)
        links.sync("ask_always")
        assertEquals("ask_always", server.caps.last().cap.level)
    }

    @Test
    fun 번호는_서버가_가진_것보다_크다() = runTest {
        added()
        server.pcs[0] = server.pcs[0].copy(cap = PcCapView("ask_always", 7, now))
        links.raise(links.sync("ask_irreversible"), "ask_irreversible")
        assertEquals(8L, server.caps.single().cap.serial)
    }

    @Test
    fun 폰_열쇠가_다르거나_PC_열쇠가_바뀐_PC_는_승인하지_못하는_것으로_보고_서명하지_않는다() = runTest {
        added()
        val newPhone = PcLinks(server, Key("NEW"), store, { "시험 사용자" }) { now }
        assertNull((newPhone.list() as ApiResult.Ok).value.single().record)
        assertTrue(newPhone.sync("ask_when_needed").isEmpty())
        server.pcs[0] = server.pcs[0].copy(pcPublicKey = "EVIL")
        assertNull((links.list() as ApiResult.Ok).value.single().record)
    }
}

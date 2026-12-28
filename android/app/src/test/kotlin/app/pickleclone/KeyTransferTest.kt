package app.pickleclone

import app.pickleclone.protocol.TransferChange
import app.pickleclone.vault.KeyReceiver
import app.pickleclone.vault.KeySender
import app.pickleclone.vault.ProximityException
import app.pickleclone.vault.ProximityLink
import app.pickleclone.vault.ProximityPeer
import app.pickleclone.vault.ProximityService
import app.pickleclone.vault.ReceiveState
import app.pickleclone.vault.SendFailure
import app.pickleclone.vault.SendState
import app.pickleclone.vault.TransferKeyPair
import app.pickleclone.vault.TransferQr
import app.pickleclone.vault.TransferSignal
import app.pickleclone.vault.proveNearby
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import kotlinx.coroutines.yield
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** 두 기기를 잇는 가짜 블루투스. 광고한 서비스를 찾는 쪽이 바로 본다. */
private class LoopLink : ProximityLink {
    val services = MutableStateFlow<Map<String, ProximityService>>(emptyMap())
    var failure: ProximityException.Reason? = null

    override suspend fun advertise(serviceUuid: String, service: ProximityService) {
        failure?.let { throw ProximityException(it) }
        services.value += serviceUuid to service
        try {
            service.awaitVerified()
        } finally {
            services.value -= serviceUuid
        }
    }

    override suspend fun scan(serviceUuid: String, exchange: suspend (ProximityPeer) -> Boolean) {
        failure?.let { throw ProximityException(it) }
        val service = services.first { serviceUuid in it }.getValue(serviceUuid)
        exchange(object : ProximityPeer {
            override suspend fun readChallenge() = service.read(0)!!

            override suspend fun writeProof(proof: ByteArray) {
                service.write(0, proof) {}
            }
        })
    }
}

/** 옮기기 요청 하나를 흉내 낸다. 나머지는 [FakeVault] 가 답한다. */
private class FakeTransfers(fake: FakeServer) {
    @Volatile var createError: String? = null
    @Volatile var sealed: String? = null

    /** 받고도 응답을 주지 않을 PUT 의 수. */
    @Volatile var lostPuts = 0

    /** 요청이 서버에서 없어졌다(만료·이미 꺼냄). */
    @Volatile var gone: String? = null
    var onPut: () -> Unit = {}

    @Volatile var noCancel = false
    val signals = MutableSharedFlow<TransferSignal>(extraBufferCapacity = 16)
    private var made = 0

    init {
        val vault = fake.handler!!
        fake.handler = { handle(it) ?: vault(it) }
    }

    private fun json(body: String, status: Int = 200) = MockResponse().setResponseCode(status).setHeader("content-type", "application/json").setBody(body)

    private fun handle(request: RecordedRequest): MockResponse? {
        val path = request.path!!.removePrefix("/v1/vault/transfers")
        if (path == request.path) return null
        val method = request.method
        return when {
            method == "POST" && path == "" -> createError?.let { json("""{"error":{"code":"$it"}}""", if (it == "reauth_required") 403 else 409) }
                ?: json("""{"requestId":"req-${++made}","expiresAt":"t"}""")
            path.endsWith("/claim") -> json("""{"model":"새 휴대폰","signedInAt":"2026-01-02T03:04:00Z","differentNetwork":true}""")
            method == "PUT" -> {
                sealed = request.body.clone().readUtf8()
                onPut()
                signal(path.split('/')[1], "sealed")
                if (lostPuts > 0) {
                    lostPuts--
                    MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
                } else {
                    MockResponse().setResponseCode(if (gone == path.split('/')[1]) 404 else 204)
                }
            }
            gone != null && path.split('/')[1] == gone -> json("""{"error":{"code":"not_found"}}""", 404)
            method == "GET" -> sealed?.let { json(it) } ?: json("""{"state":"waiting"}""", 202)
            method == "DELETE" -> MockResponse().setResponseCode(if (noCancel) 404 else 204)
            else -> null
        }
    }

    fun signal(id: String, state: String) {
        signals.tryEmit(TransferSignal.Changed(TransferChange(id, state)))
    }
}

class KeyTransferTest {
    private val server = FakeServer()
    private val node = FakeVault(server)
    private val transfers = FakeTransfers(server)
    private val link = LoopLink()
    private val front = MutableStateFlow(true)

    @After
    fun stop() = server.shutdown()

    private val holderKeys = node.keyStore
    private val newKeys = FakeKeyStore()

    private fun holder() = node.vault(Harness(server))

    private fun newDevice() = node.vault(Harness(server), keys = newKeys)

    private fun deleted() = server.requests.filter { it.method == "DELETE" }.map { it.path }

    private fun run(block: suspend kotlinx.coroutines.CoroutineScope.() -> Unit) = runBlocking { withTimeout(10_000) { block() } }

    private fun receiver(pause: suspend (Long) -> Unit = { awaitCancellation() }) =
        KeyReceiver(newDevice(), link, "새 휴대폰", transfers.signals, front, pause)

    private suspend fun KeyReceiver.showing(id: String) =
        state.first { it is ReceiveState.Showing && TransferQr.parse(it.qr)!!.requestId == id } as ReceiveState.Showing

    @Test
    fun `가까이 있는 두 기기 사이로 키가 옮겨진다`() = run {
        assertNull(holder().createKey())
        val receiver = receiver()
        val receiving = launch { receiver.run() }
        val qr = receiver.showing("req-1").qr

        val sender = KeySender(holder(), link, transfers.signals, front)
        val sending = async { sender.run { qr } }
        val confirm = sender.state.first { it is SendState.Confirm && it.nearby } as SendState.Confirm
        assertEquals("새 휴대폰", confirm.claim.model)
        sender.send()
        sending.await()
        receiving.join()

        assertEquals(SendState.Sent, sender.state.value)
        assertEquals(ReceiveState.Done, receiver.state.value)
        assertArrayEquals(holderKeys.keys.getValue(FakeVault.USER), newKeys.keys.getValue(FakeVault.USER))
        assertEquals(emptyList<String>(), deleted())
    }

    @Test
    fun `다른 키로 봉인한 값은 저장하지 않는다`() = run {
        assertNull(holder().createKey())
        val receiver = receiver()
        val receiving = launch { receiver.run() }
        receiver.showing("req-1")
        transfers.sealed = """{"keyId":"0000000000000000","enc":"AAAA","ct":"AAAA"}"""
        transfers.signal("req-1", "sealed")
        receiving.join()
        assertEquals(ReceiveState.Ended(expired = false), receiver.state.value)
        assertEquals(emptyMap<String, ByteArray>(), newKeys.keys.toMap())
    }

    @Test
    fun `QR 은 새 요청이 만들어진 뒤에 바뀌고 다른 기기가 확인 중이면 멈춘다`() = run {
        assertNull(holder().createKey())
        val ticks = Channel<Unit>()
        val receiver = receiver { ticks.receive() }
        val receiving = launch { receiver.run() }
        val first = receiver.showing("req-1")
        ticks.send(Unit)
        val second = receiver.showing("req-2")
        assertEquals(false, first.qr == second.qr)

        transfers.createError = "transfer_busy"
        ticks.send(Unit)
        val kept = receiver.state.first { it is ReceiveState.Showing && it.claimed } as ReceiveState.Showing
        assertEquals(second.qr, kept.qr)
        receiving.cancelAndJoin()
        assertEquals(listOf("/v1/vault/transfers/req-2"), deleted())
    }

    @Test
    fun `로그인한 지 오래면 다시 로그인을 받고 블루투스를 못 쓰면 까닭을 알린다`() = run {
        assertNull(holder().createKey())
        transfers.createError = "reauth_required"
        val old = receiver()
        old.run()
        assertEquals(ReceiveState.Reauth, old.state.value)

        transfers.createError = null
        link.failure = ProximityException.Reason.OFF
        val off = receiver()
        off.run()
        assertEquals(ReceiveState.Blocked(ProximityException.Reason.OFF), off.state.value)
    }

    private fun qr(userId: String = FakeVault.USER) = TransferKeyPair().use { TransferQr("req-9", userId, it.publicKey).encode() }

    private fun claims() = server.requests.count { it.path!!.endsWith("/claim") }

    @Test
    fun `다른 계정의 QR 과 키가 다른 기기는 선점하지 않는다`() = run {
        assertNull(holder().createKey())
        val sender = KeySender(holder(), link, transfers.signals, front)
        sender.run { "https://example.com" }
        assertEquals(SendState.Failed(SendFailure.STALE_QR), sender.state.value)
        sender.run { qr("user-2") }
        assertEquals(SendState.Failed(SendFailure.OTHER_ACCOUNT), sender.state.value)
        val stranger = KeySender(newDevice(), link, transfers.signals, front)
        stranger.run { qr() }
        assertEquals(SendState.Failed(SendFailure.KEY_DIFFERS), stranger.state.value)
        assertEquals(0, claims())
    }

    @Test
    fun `확인 전에 뒤로 가거나 광고를 못 하면 요청을 취소하고 올리지 않는다`() = run {
        assertNull(holder().createKey())
        val sender = KeySender(holder(), link, transfers.signals, front)
        val sending = async(start = CoroutineStart.UNDISPATCHED) { sender.run { qr() } }
        sender.state.first { it is SendState.Confirm }
        // 확인 전의 「보내기」는 듣지 않는다.
        sender.send()
        link.services.first { it.isNotEmpty() }
        front.value = false
        sending.await()
        assertEquals(SendState.Failed(SendFailure.ENDED), sender.state.value)

        front.value = true
        link.failure = ProximityException.Reason.UNSUPPORTED
        sender.run { qr() }
        assertEquals(SendState.Blocked(ProximityException.Reason.UNSUPPORTED), sender.state.value)
        assertEquals(List(2) { "/v1/vault/transfers/req-9" }, deleted())
        assertNull(transfers.sealed)
    }

    @Test
    fun `확인 화면에서 요청이 만료되면 누르지 않아도 끝났다고 알린다`() = run {
        assertNull(holder().createKey())
        val keys = TransferKeyPair()
        val qr = TransferQr("req-9", FakeVault.USER, keys.publicKey).encode()
        val expiry = CompletableDeferred<Unit>()
        val sender = KeySender(holder(), link, transfers.signals, front) { expiry.await() }
        val sending = async { sender.run { qr } }
        val proving = launch { link.proveNearby(keys, "req-9") {} }
        sender.state.first { it is SendState.Confirm && it.nearby }
        proving.join()
        expiry.complete(Unit)
        withTimeout(2_000) { sending.await() }
        assertEquals(SendState.Failed(SendFailure.ENDED), sender.state.value)
        assertNull(transfers.sealed)
        keys.close()
    }

    @Test
    fun `올린 응답을 잃으면 한 번 더 올리고 그래도 모르면 취소 결과로 가른다`() = run {
        assertNull(holder().createKey())
        val keys = TransferKeyPair()
        val qr = TransferQr("req-9", FakeVault.USER, keys.publicKey).encode()
        suspend fun send(lost: Int, taken: Boolean): SendState {
            transfers.lostPuts = lost
            transfers.gone = "req-9".takeIf { taken }
            val sender = KeySender(holder(), link, transfers.signals, front)
            val sending = async { sender.run { qr } }
            val proving = launch { link.proveNearby(keys, "req-9") {} }
            sender.state.first { it is SendState.Confirm && it.nearby }
            proving.join()
            sender.send()
            sending.await()
            return sender.state.value
        }
        // OkHttp 가 스스로 두 번까지 다시 보내므로 셋을 잃어야 앱의 다시 보내기까지 간다.
        assertEquals(SendState.Sent, send(lost = 3, taken = false))
        assertEquals(emptyList<String>(), deleted())
        // 계속 잃어도 취소가 되면 올라간 것이 없다.
        assertEquals(SendState.Failed(SendFailure.NETWORK), send(lost = 100, taken = false))
        assertEquals(1, deleted().size)
        // 다시 올리기가 404 인데 가져간 기기가 그대로면 만료다.
        assertEquals(SendState.Failed(SendFailure.ENDED), send(lost = 3, taken = true))
        // 새 기기가 받아 갔으면 보낸 것이다.
        transfers.onPut = { node.takenBy = """{"model":"새 휴대폰","at":"t"}""" }
        assertEquals(SendState.Sent, send(lost = 3, taken = true))
        // 계속 잃고 취소도 404 면 알 수 없다.
        transfers.noCancel = true
        assertEquals(SendState.Failed(SendFailure.UNCONFIRMED), send(lost = 100, taken = false))
        keys.close()
    }

    @Test
    fun `뒤에 있다 돌아오면 만료된 QR 대신 새 QR 을 만든다`() = run {
        assertNull(holder().createKey())
        val ticks = Channel<Unit>()
        val receiver = receiver { ticks.receive() }
        val receiving = launch { receiver.run() }
        receiver.showing("req-1")

        // 복귀 신호가 타이머보다 먼저
        front.value = false
        yield()
        transfers.gone = "req-1"
        front.value = true
        receiver.showing("req-2")

        // 타이머가 복귀 신호보다 먼저
        front.value = false
        yield()
        transfers.gone = "req-2"
        ticks.send(Unit)
        front.value = true
        receiver.showing("req-3")
        receiving.cancelAndJoin()
    }

    @Test
    fun `스캐너에서 막 돌아와 아직 뒤로 읽히면 앞으로 온 뒤에 가까이 확인을 시작한다`() = run {
        assertNull(holder().createKey())
        front.value = false
        val sender = KeySender(holder(), link, transfers.signals, front)
        val sending = launch { sender.run { qr() } }
        sender.state.first { it is SendState.Confirm }
        yield()
        assertEquals(emptySet<String>(), link.services.value.keys)
        front.value = true
        link.services.first { it.isNotEmpty() }
        sending.cancelAndJoin()
    }
}

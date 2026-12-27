package app.pickleclone.vault

import kotlin.test.Test
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/** 가짜 전송 계층. 플랫폼 구현과 같은 [ProximityService]·[exchangeWithFound] 를 쓰고, 읽기를 ATT 처럼 MTU-1 조각으로 나눈다. */
private class Air(private val mtu: Int = 23) : ProximityLink {
    private val advertised = CompletableDeferred<Pair<String, ProximityService>>()
    var advertising = false
    var connections = 0
    var open = 0
    val offsets = mutableListOf<Int>()

    /** 앞의 몇 번 연결을 어디서 끊을지. */
    var dropOnRead = 0
    var dropOnResponse = 0
    var hangOnRead = 0

    /** 끊을 때 플랫폼이 보내는 끊김 알림. 없으면 끊자마자 온 것으로 본다. */
    var disconnect: (() -> Deferred<Unit>)? = null
    val log = mutableListOf<String>()

    /** 블루투스를 끈다. */
    val off = CompletableDeferred<ProximityException>()

    fun turnOff() {
        off.complete(ProximityException(ProximityException.Reason.OFF))
    }

    override suspend fun advertise(serviceUuid: String, service: ProximityService) {
        advertising = true
        advertised.complete(serviceUuid to service)
        try {
            service.awaitVerifiedOr(off)
        } finally {
            advertising = false
        }
    }

    override suspend fun scan(serviceUuid: String, exchange: suspend (ProximityPeer) -> Boolean) {
        untilFailure(off) { search(serviceUuid, exchange) }
    }

    private suspend fun search(serviceUuid: String, exchange: suspend (ProximityPeer) -> Boolean) {
        val (uuid, service) = advertised.await()
        if (uuid != serviceUuid) awaitCancellation()
        // 실제 광고처럼 같은 기기가 되풀이해 보인다.
        val found = Channel<Unit>(Channel.CONFLATED)
        found.trySend(Unit)
        exchangeWithFound(found, {
            connections++
            log += "연결"
            open++
            found.trySend(Unit)
            object : ProximityConnection {
                override suspend fun readChallenge(): ByteArray {
                    if (hangOnRead-- > 0) awaitCancellation()
                    var value = ByteArray(0)
                    do {
                        if (dropOnRead > 0 && value.isNotEmpty()) {
                            dropOnRead--
                            throw ProximityException(ProximityException.Reason.FAILED)
                        }
                        offsets += value.size
                        val part = service.read(value.size)!!.let { it.copyOf(minOf(it.size, mtu - 1)) }
                        value += part
                    } while (part.size == mtu - 1)
                    return value
                }

                override suspend fun writeProof(proof: ByteArray) {
                    val accepted = advertising && service.write(0, proof) { log += if (service.isVerified) "확인 뒤 응답" else "응답" }
                    if (!accepted || dropOnResponse-- > 0) throw ProximityException(ProximityException.Reason.FAILED)
                }

                override suspend fun close() {
                    open--
                    disconnect?.let {
                        awaitDisconnected(it())
                        log += "닫힘"
                    }
                }
            }
        }, exchange)
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class ProximityTest {
    private val requestId = "tr-fake-request"
    private val keys = TransferKeyPair(ByteArray(32) { 5 })

    private fun TestScope.holder(air: Air) = async { air.confirmNearby(keys.publicKey, requestId) }

    @Test
    fun `작은 MTU 로 나눠 읽어도 두 기기가 같은 r 을 얻는다`() = runTest {
        val air = Air(mtu = 23)
        val holder = holder(air)
        var received: ByteArray? = null
        air.proveNearby(keys, requestId) { received = it }
        assertArrayEquals(holder.await()!!, received!!)
        assertEquals(listOf(0, 22, 44), air.offsets)
        assertEquals(0, air.open)
        assertFalse(air.advertising)
    }

    @Test
    fun `읽다가 끊기면 다시 연결한다`() = runTest {
        val air = Air().apply { dropOnRead = 2 }
        val holder = holder(air)
        air.proveNearby(keys, requestId) {}
        assertNotNull(holder.await())
        assertEquals(3, air.connections)
        assertEquals(0, air.open)
    }

    @Test
    fun `멈춘 연결은 버리고 다시 연결한다`() = runTest {
        val air = Air().apply { hangOnRead = 1 }
        val holder = holder(air)
        air.proveNearby(keys, requestId) {}
        assertNotNull(holder.await())
        assertEquals(PROXIMITY_PEER_TIMEOUT_MS, currentTime)
        assertEquals(2, air.connections)
    }

    @Test
    fun `쓰기 응답을 못 받아도 r 은 남는다`() = runTest {
        val air = Air().apply { dropOnResponse = 1 }
        val holder = holder(air)
        var received: ByteArray? = null
        val scanner = launch { air.proveNearby(keys, requestId) { received = it } }
        assertArrayEquals(holder.await()!!, received!!)
        scanner.cancel()
    }

    @Test
    fun `30초 안에 확인하지 못하면 광고를 멈춘다`() = runTest {
        val air = Air()
        val holder = holder(air)
        runCurrent()
        advanceTimeBy(PROXIMITY_TIMEOUT_MS - 1)
        assertTrue(air.advertising)
        advanceTimeBy(2)
        assertNull(holder.await())
        assertFalse(air.advertising)
    }

    @Test
    fun `다른 키의 QR 을 찾는 기기는 연결하지 못한다`() = runTest {
        val air = Air()
        val holder = holder(air)
        val scanner = launch(start = CoroutineStart.UNDISPATCHED) { air.proveNearby(TransferKeyPair(ByteArray(32) { 6 }), requestId) {} }
        assertNull(holder.await())
        assertEquals(0, air.connections)
        scanner.cancel()
    }

    @Test
    fun `답을 보낸 뒤에 확인을 끝낸다`() = runTest {
        val air = Air()
        val holder = holder(air)
        air.proveNearby(keys, requestId) {}
        assertNotNull(holder.await())
        assertEquals(listOf("연결", "응답"), air.log)
    }

    @Test
    fun `블루투스가 꺼지면 양쪽이 바로 OFF 로 끝난다`() = runTest {
        val air = Air().apply { hangOnRead = 1 }
        val holder = backgroundScope.async { runCatching { air.confirmNearby(keys.publicKey, requestId) } }
        val scanner = backgroundScope.async { runCatching { air.proveNearby(keys, requestId) {} } }
        runCurrent()
        air.turnOff()
        for (result in listOf(holder.await(), scanner.await())) {
            assertEquals(ProximityException.Reason.OFF, (result.exceptionOrNull() as ProximityException).reason)
        }
        assertEquals(0L, currentTime)
        assertEquals(0, air.open)
        assertFalse(air.advertising)
    }

    @Test
    fun `끊김 알림을 받은 뒤에 다음 연결을 시작한다`() = runTest {
        val air = Air().apply {
            dropOnRead = 1
            disconnect = {
                backgroundScope.async {
                    delay(200)
                    log += "끊김"
                    Unit
                }
            }
        }
        val holder = holder(air)
        air.proveNearby(keys, requestId) {}
        assertNotNull(holder.await())
        assertEquals(listOf("연결", "끊김", "닫힘", "연결"), air.log.take(4))
    }

    @Test
    fun `끊김 알림이 없으면 잠시 뒤에 다음 연결을 시작한다`() = runTest {
        val air = Air().apply {
            dropOnRead = 1
            disconnect = { CompletableDeferred() }
        }
        val holder = holder(air)
        air.proveNearby(keys, requestId) {}
        assertNotNull(holder.await())
        assertEquals(2, air.connections)
        assertEquals(2 * PROXIMITY_DISCONNECT_TIMEOUT_MS, currentTime)
    }

    @Test
    fun `특성은 offset 읽기와 한 번에 쓴 16바이트만 받는다`() {
        val service = ProximityService(ByteArray(64) { it.toByte() }) { it.size == 16 }
        assertEquals(64, service.read(0)!!.size)
        assertArrayEquals(byteArrayOf(62, 63), service.read(62)!!)
        assertEquals(0, service.read(64)!!.size)
        assertNull(service.read(65))
        assertNull(service.read(-1))
        assertFalse(service.write(1, ByteArray(16)) {})
        assertFalse(service.write(0, ByteArray(15)) {})
        assertFalse(service.write(0, ByteArray(17)) {})
        assertTrue(service.write(0, ByteArray(16)) {})
    }
}

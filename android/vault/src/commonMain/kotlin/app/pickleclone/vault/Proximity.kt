package app.pickleclone.vault

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/*
 * 가까이 있는지 확인. 어댑터 [ProximityLink] 는 바이트만 나르고, 값을 만들고 판정하는 것은 [VaultTransfer] 다.
 * 구현은 앱이 앞에 있을 때만 쓰고, 부른 코루틴을 취소하면 광고·찾기·연결을 모두 내린다.
 */

interface ProximityLink {
    /** 키를 가진 기기(peripheral). `serviceUuid` 하나만 광고하고 [ProximityService.awaitVerified] 가 끝나면 광고와 서비스를 내린다. */
    suspend fun advertise(serviceUuid: String, service: ProximityService)

    /** 새 기기(central). 찾은 기기에 연결해 [exchange] 에 넘긴다. `true` 면 끝내고, `false` 거나 실패하면 끊고 계속 찾는다. */
    suspend fun scan(serviceUuid: String, exchange: suspend (ProximityPeer) -> Boolean)
}

/** 연결한 상대의 두 특성. 실패하면 [ProximityException]. */
interface ProximityPeer {
    suspend fun readChallenge(): ByteArray

    /** 응답 있는 쓰기. 상대가 거절하면 실패한다. */
    suspend fun writeProof(proof: ByteArray)
}

class ProximityException(val reason: Reason) : RuntimeException(reason.name) {
    enum class Reason {
        /** 블루투스가 꺼짐 */
        OFF,

        /** 블루투스 권한 거절(안드로이드 11 이하의 찾기는 위치 권한) */
        PERMISSION,

        /** 안드로이드 11 이하의 찾기에 필요한 휴대폰 위치가 꺼짐 */
        LOCATION_OFF,

        /** BLE·advertiser·GATT 서버가 없음 */
        UNSUPPORTED,

        /** 그 밖의 오류. 다시 시도한다 */
        FAILED,
    }
}

/** GATT 서비스의 두 특성이 받는 요청을 판정한다. 플랫폼 구현은 여기에 넘기고 답을 돌려준다. */
class ProximityService(challenge: ByteArray, private val accepts: (ByteArray) -> Boolean) {
    private val challenge = challenge.copyOf()
    private val verified = CompletableDeferred<Unit>()

    /** `offset` 부터의 나머지. 길이를 넘으면 `null`(`invalidOffset`). 나눠 읽는 마지막은 빈 배열이다. */
    fun read(offset: Int): ByteArray? = if (offset in 0..challenge.size) challenge.copyOfRange(offset, challenge.size) else null

    internal val isVerified get() = verified.isCompleted

    /**
     * 맞는 proof 를 `offset` 0 에 16바이트 한 번에 쓴 것만 받는다. [respond] 로 상대에게 답을 보낸 뒤에
     * 확인을 끝낸다(확인이 끝나면 광고와 서비스를 내린다).
     */
    fun write(offset: Int, value: ByteArray, respond: (accepted: Boolean) -> Unit): Boolean {
        val accepted = offset == 0 && value.size == VaultTransfer.PROOF_BYTES && accepts(value)
        respond(accepted)
        if (accepted) verified.complete(Unit)
        return accepted
    }

    suspend fun awaitVerified() = verified.await()

    /** [awaitVerified] 와 광고 실패 가운데 먼저 온 것. 실패면 던진다. */
    internal suspend fun awaitVerifiedOr(failure: Deferred<ProximityException>) = select {
        verified.onAwait { }
        failure.onAwait { throw it }
    }
}

/** 선점 뒤 이 시간 안에 확인하지 못하면 요청을 취소한다. */
const val PROXIMITY_TIMEOUT_MS = 30_000L

/**
 * 키를 가진 기기. 새 r 을 봉인해 광고하고 맞는 proof 를 기다린다. 확인되면 r(MK 봉인에 쓰고 0 으로 지운다), 시간이 지나면 `null`.
 */
suspend fun ProximityLink.confirmNearby(publicKey: ByteArray, requestId: String): ByteArray? {
    val secret = VaultTransfer.newSecret()
    var verified = false
    try {
        val service = ProximityService(VaultTransfer.sealChallenge(publicKey, requestId, secret)) {
            VaultTransfer.proofMatches(secret, requestId, it)
        }
        val uuid = VaultTransfer.serviceUuid(publicKey, requestId)
        verified = withTimeoutOrNull(PROXIMITY_TIMEOUT_MS) { advertise(uuid, service) } != null
        return secret.takeIf { verified }
    } finally {
        if (!verified) secret.fill(0)
    }
}

/**
 * 새 기기. 요청의 서비스를 찾아 r 을 열고 proof 를 쓴다. r 은 proof 를 쓰기 **전에** [onSecret] 로 넘긴다 —
 * 쓰기의 응답을 못 받고 끊겨도 상대는 확인했을 수 있어 내려받은 값을 열 r 이 있어야 한다.
 */
suspend fun ProximityLink.proveNearby(keys: TransferKeyPair, requestId: String, onSecret: (ByteArray) -> Unit) {
    scan(VaultTransfer.serviceUuid(keys.publicKey, requestId)) { peer ->
        val secret = VaultTransfer.openChallenge(keys, requestId, peer.readChallenge())
        val proof = VaultTransfer.proof(secret, requestId)
        onSecret(secret)
        peer.writeProof(proof)
        true
    }
}

/** 플랫폼 구현이 연결한 상대. [close] 가 끊는다. */
internal interface ProximityConnection : ProximityPeer {
    /** 끊는다. 플랫폼이 끊김을 알려 주면 그것까지 기다린다. */
    suspend fun close()
}

/** 시작한 뒤의 실패(블루투스 꺼짐)가 [failure] 로 오면 [block] 을 멈추고 던진다. */
internal suspend fun <T> untilFailure(failure: Deferred<ProximityException>, block: suspend () -> T): T = coroutineScope {
    val work = async { block() }
    select {
        failure.onAwait {
            work.cancel()
            throw it
        }
        work.onAwait { it }
    }
}

/** 끊김 알림을 기다리는 시간. */
internal const val PROXIMITY_DISCONNECT_TIMEOUT_MS = 1_000L

/** 끊김 알림을 받고 돌아온다. 오지 않으면 잠시 뒤에 넘어가고, 취소되는 중에도 기다린다. */
internal suspend fun awaitDisconnected(disconnected: Deferred<Unit>) {
    withContext(NonCancellable) { withTimeoutOrNull(PROXIMITY_DISCONNECT_TIMEOUT_MS) { disconnected.await() } }
}

/** 연결·읽기·쓰기가 멈춘 상대를 버리는 시간. */
internal const val PROXIMITY_PEER_TIMEOUT_MS = 10_000L

/** 플랫폼 구현의 찾기 루프. `found` 는 지금 광고를 본 기기다(가장 새것 하나만 둔다). */
internal suspend fun <D> exchangeWithFound(found: ReceiveChannel<D>, connect: suspend (D) -> ProximityConnection, exchange: suspend (ProximityPeer) -> Boolean) {
    for (device in found) {
        var connection: ProximityConnection? = null
        val done = try {
            withTimeoutOrNull(PROXIMITY_PEER_TIMEOUT_MS) {
                val opened = connect(device).also { connection = it }
                exchange(opened)
            }
        } catch (_: ProximityException) {
            false
        } catch (_: VaultCryptoException) {
            false
        } finally {
            connection?.close()
        }
        if (done == true) return
    }
}

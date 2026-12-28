package app.pickleclone.vault

import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.TransferChange
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withContext
import kotlin.concurrent.Volatile

/*
 * 보관함 키 옮기기의 두 흐름(명세 13). 암호 형식은 `vault` 의 [VaultTransfer], 블루투스는 [ProximityLink] 다.
 * 두 흐름은 화면이 떠 있는 동안만 돈다: 부른 코루틴을 취소하면 광고·찾기를 내리고 남은 요청을 취소한다.
 */

/** 흐름이 받는 바깥 사건. */
sealed interface TransferSignal {
    data class Changed(val change: TransferChange) : TransferSignal

    /** WebSocket 이 다시 붙었다. 놓친 신호가 있을 수 있다. */
    data object Reconnected : TransferSignal
}

/** QR 을 바꾸는 간격. */
const val QR_ROTATE_MS = 30_000L

/** 선점을 안 뒤 신호가 없을 때 한 번 내려받는 시간. */
const val CLAIMED_WAIT_MS = 120_000L

/** 새 기기 화면의 상태. */
sealed interface ReceiveState {
    data object Preparing : ReceiveState

    /** [claimed] 면 다른 기기가 확인 중이라 QR 을 더 바꾸지 않는다. */
    data class Showing(val qr: String, val claimed: Boolean = false) : ReceiveState

    /** 「다시 만들기」. */
    data class Ended(val expired: Boolean) : ReceiveState

    /** 로그인한 지 5분이 지났다. */
    data object Reauth : ReceiveState

    data class Blocked(val reason: ProximityException.Reason) : ReceiveState
    data object Done : ReceiveState
}

/** 지금 띄운 QR 의 요청. 비공개 키와 r 은 메모리에만 있다. */
private class Offer(val id: String, val keys: TransferKeyPair) {
    @Volatile var secret: ByteArray? = null
    var scan: Job? = null

    suspend fun drop() {
        scan?.cancelAndJoin()
        keys.close()
        secret?.fill(0)
    }
}

class KeyReceiver(
    private val vault: Vault,
    private val link: ProximityLink,
    private val model: String,
    private val signals: Flow<TransferSignal>,
    /** 앱이 앞에 있는가. 뒤로 가면 찾기를 멈춘다. */
    private val foreground: StateFlow<Boolean>,
    private val pause: suspend (Long) -> Unit = { delay(it) },
) {
    private val _state = MutableStateFlow<ReceiveState>(ReceiveState.Preparing)
    val state: StateFlow<ReceiveState> = _state

    private var offer: Offer? = null

    /** 상태를 끝낼 때까지 돈다. 「다시 만들기」는 다시 부른다. */
    suspend fun run() {
        _state.value = ReceiveState.Preparing
        try {
            coroutineScope {
                val events = Channel<TransferSignal>(Channel.UNLIMITED)
                val listening = launch(start = CoroutineStart.UNDISPATCHED) { signals.collect { events.send(it) } }
                val returned = launch {
                    var away = false
                    foreground.collect {
                        if (!it) away = true else if (away) {
                            away = false
                            events.send(TransferSignal.Reconnected)
                        }
                    }
                }
                val end = drive(events)
                listening.cancel()
                returned.cancel()
                offer?.scan?.cancel()
                _state.value = end
            }
        } finally {
            withContext(NonCancellable) {
                val left = offer
                offer = null
                left?.drop()
                if (left != null && _state.value != ReceiveState.Done) cancel(left.id)
            }
        }
    }

    private suspend fun CoroutineScope.drive(events: Channel<TransferSignal>): ReceiveState {
        val scanFailed = CompletableDeferred<ProximityException.Reason>()
        var claimed = false
        var timer: Job? = null
        val tick = Channel<Unit>(Channel.CONFLATED)
        fun arm(millis: Long) {
            timer?.cancel()
            timer = launch { pause(millis); tick.send(Unit) }
        }

        fun claim() {
            if (claimed) return
            claimed = true
            offer?.let { _state.value = ReceiveState.Showing(qr(it), claimed = true) }
            arm(CLAIMED_WAIT_MS)
        }

        /** 끝났으면 마지막 상태. */
        suspend fun rotate(): ReceiveState? {
            foreground.first { it }
            val next = TransferKeyPair()
            return when (val r = vault.sessions.authorized { vault.api.createTransfer(it, model) }) {
                is ApiResult.Ok -> {
                    offer?.drop()
                    val made = Offer(r.value.requestId, next)
                    offer = made
                    made.scan = launch { scan(made, scanFailed) }
                    _state.value = ReceiveState.Showing(qr(made))
                    arm(QR_ROTATE_MS)
                    null
                }
                else -> {
                    next.close()
                    val code = (r as? ApiResult.Failure)?.error?.code
                    when {
                        code == "transfer_busy" && offer != null -> null.also { claim() }
                        code == "reauth_required" -> ReceiveState.Reauth
                        // 409 면 앞의 것을 그대로 둔다.
                        (r as? ApiResult.Failure)?.status == 409 && offer != null -> null.also { arm(QR_ROTATE_MS) }
                        else -> ReceiveState.Ended(expired = false)
                    }
                }
            }
        }

        try {
            rotate()?.let { return it }
            while (true) {
                val end: ReceiveState? = select {
                    scanFailed.onAwait { ReceiveState.Blocked(it) }
                    tick.onReceive { if (claimed) download() else rotate() }
                    events.onReceive { signal ->
                        when (signal) {
                            // 뒤에 있는 사이 찍히지 않은 QR 이 만료됐으면 끝내지 않고 새로 만든다.
                            TransferSignal.Reconnected -> download().let { if (!claimed && it == ReceiveState.Ended(expired = true)) rotate() else it }
                            is TransferSignal.Changed -> if (signal.change.requestId != offer?.id) {
                                null
                            } else if (signal.change.state == "claimed") {
                                null.also { claim() }
                            } else {
                                download()
                            }
                        }
                    }
                }
                if (end != null) return end
            }
        } finally {
            timer?.cancel()
        }
    }

    private fun qr(offer: Offer): String = TransferQr(offer.id, vault.userId().orEmpty(), offer.keys.publicKey).encode()

    private suspend fun scan(offer: Offer, failed: CompletableDeferred<ProximityException.Reason>) {
        var proved = false
        foreground.collectLatest { front ->
            if (!front || proved) return@collectLatest
            try {
                link.proveNearby(offer.keys, offer.id) { offer.secret = it }
                proved = true
            } catch (e: ProximityException) {
                failed.complete(e.reason)
            }
        }
    }

    /** 내려받아 저장한다. 아직이면 `null`. */
    private suspend fun download(): ReceiveState? {
        val current = offer ?: return null
        val userId = vault.userId() ?: return ReceiveState.Ended(expired = false)
        val r = vault.sessions.authorized { vault.api.downloadTransfer(it, current.id) }
        if (r !is ApiResult.Ok) {
            // 만료·취소·이미 꺼낸 요청. 네트워크 오류는 다음 신호에서 다시 받는다.
            return if ((r as? ApiResult.Failure)?.status == 404) ReceiveState.Ended(expired = true) else null
        }
        val (keyId, enc, ct) = Triple(r.value.keyId ?: return null, r.value.enc, r.value.ct)
        // 꺼낸 값은 서버에서 지워졌다. 여기서부터 실패하면 다시 만든다.
        val failed = ReceiveState.Ended(expired = false)
        val secret = current.secret ?: return failed
        val sealed = SealedMasterKey(B64u.decode(enc ?: return failed) ?: return failed, B64u.decode(ct ?: return failed) ?: return failed)
        val server = (vault.sessions.authorized { vault.api.overview(it) } as? ApiResult.Ok)?.value?.key ?: return failed
        val saved = withContext(vault.io) {
            var master: ByteArray? = null
            try {
                val opened = VaultTransfer.openMasterKey(current.keys, secret, userId, current.id, keyId, sealed).also { master = it }
                val matches = AccountKeys.derive(opened).use { it.signPk == server.signPk && it.logPk == server.logPk }
                if (matches) vault.keys.save(userId, opened)
                matches
            } catch (_: Exception) {
                false
            } finally {
                master?.fill(0)
            }
        }
        if (!saved) return failed
        _state.value = ReceiveState.Done
        vault.received()
        return ReceiveState.Done
    }

    private suspend fun cancel(id: String) {
        vault.sessions.authorized { vault.api.cancelTransfer(it, id) }
    }
}

/** 키를 보내지 않고 끝난 까닭. */
enum class SendFailure {
    /** 지난 QR, 이미 선점한 요청, 옮기기 QR 이 아닌 것 */
    STALE_QR,
    OTHER_ACCOUNT,
    KEY_DIFFERS,

    /** 30초 안에 가까이 있는지 확인하지 못함 */
    NOT_FOUND,
    ENDED,
    NETWORK,
    DEVICE,

    /** 올린 응답을 잃어 새 기기가 받았는지 알 수 없음 */
    UNCONFIRMED,
}

/** 키를 가진 기기 화면의 상태. */
sealed interface SendState {
    /** 카메라로 QR 을 읽는 중. */
    data object Scanning : SendState
    data object Claiming : SendState

    /** 확인 화면. [nearby] 전에는 보낼 수 없다. */
    data class Confirm(val claim: TransferClaim, val nearby: Boolean, val sending: Boolean = false) : SendState
    data class Failed(val why: SendFailure) : SendState
    data class Blocked(val reason: ProximityException.Reason) : SendState
    data object Sent : SendState
}

class KeySender(
    private val vault: Vault,
    private val link: ProximityLink,
    private val signals: Flow<TransferSignal>,
    private val foreground: StateFlow<Boolean>,
    private val pause: suspend (Long) -> Unit = { delay(it) },
) {
    private val _state = MutableStateFlow<SendState>(SendState.Scanning)
    val state: StateFlow<SendState> = _state

    private val confirmed = CompletableDeferred<Unit>()

    /** 「보내기」. 화면 잠금을 푼 뒤에 부른다. */
    fun send() {
        if ((_state.value as? SendState.Confirm)?.nearby == true) confirmed.complete(Unit)
    }

    /** 읽은 QR 하나를 처리한다. [scan] 이 `null` 이면(카메라를 닫음) `false`. */
    suspend fun run(scan: suspend () -> String?): Boolean {
        _state.value = SendState.Scanning
        val text = scan() ?: return false
        _state.value = SendState.Claiming
        _state.value = transfer(text)
        return true
    }

    private suspend fun transfer(text: String): SendState {
        val qr = TransferQr.parse(text) ?: return SendState.Failed(SendFailure.STALE_QR)
        val userId = vault.userId() ?: return SendState.Failed(SendFailure.DEVICE)
        if (qr.userId != userId) return SendState.Failed(SendFailure.OTHER_ACCOUNT)
        val server = when (val r = vault.sessions.authorized { vault.api.overview(it) }) {
            is ApiResult.Ok -> r.value.key ?: return SendState.Failed(SendFailure.KEY_DIFFERS)
            else -> return SendState.Failed(SendFailure.NETWORK)
        }
        val mine = withContext(vault.io) {
            try {
                vault.loadKeys(userId)?.use { it.signPk == server.signPk && it.logPk == server.logPk } ?: false
            } catch (_: Exception) {
                null
            }
        } ?: return SendState.Failed(SendFailure.DEVICE)
        if (!mine) return SendState.Failed(SendFailure.KEY_DIFFERS)

        var claimed = false
        var sent = false
        var secret: ByteArray? = null
        try {
            val claim = when (val r = vault.sessions.authorized { vault.api.claimTransfer(it, qr.requestId) }) {
                is ApiResult.Ok -> r.value
                is ApiResult.Failure -> return SendState.Failed(SendFailure.STALE_QR)
                is ApiResult.NetworkError -> return SendState.Failed(SendFailure.NETWORK)
            }
            claimed = true
            _state.value = SendState.Confirm(claim, nearby = false)
            return coroutineScope {
                val cancelled = CompletableDeferred<Unit>()
                val listening = launch(start = CoroutineStart.UNDISPATCHED) {
                    signals.collect { if (it is TransferSignal.Changed && it.change.requestId == qr.requestId && it.change.state == "cancelled") cancelled.complete(Unit) }
                }
                // 만료는 서버가 알리지 않는다. 선점한 때부터 재어 「보내기」를 기다리지 않고 끝낸다.
                val expiry = launch { pause(CLAIMED_WAIT_MS); cancelled.complete(Unit) }
                try {
                    val proof = async { verify(qr) }
                    val verified: Pair<ByteArray?, SendState?> = select {
                        proof.onAwait { it }
                        cancelled.onAwait { null to SendState.Failed(SendFailure.ENDED) }
                    }
                    proof.cancel()
                    verified.second?.let { return@coroutineScope it }
                    secret = verified.first
                    _state.value = SendState.Confirm(claim, nearby = true)
                    val ended = select<SendState?> {
                        confirmed.onAwait { null }
                        cancelled.onAwait { SendState.Failed(SendFailure.ENDED) }
                    }
                    if (ended != null) return@coroutineScope ended
                    _state.value = SendState.Confirm(claim, nearby = true, sending = true)
                    upload(qr, userId, server, secret!!).also { sent = it == SendState.Sent }.let { result ->
                        if (result != SendState.Failed(SendFailure.UNCONFIRMED)) return@let result
                        // 취소되면 올라간 것이 없다. 취소하지 못하면 새 기기가 이미 받았을 수 있다.
                        claimed = false
                        if (cancel(qr.requestId) is ApiResult.Ok) SendState.Failed(SendFailure.NETWORK) else result
                    }
                } finally {
                    listening.cancel()
                    expiry.cancel()
                }
            }
        } finally {
            secret?.fill(0)
            if (claimed && !sent) withContext(NonCancellable) { cancel(qr.requestId) }
        }
    }

    private suspend fun cancel(id: String) = vault.sessions.authorized { vault.api.cancelTransfer(it, id) }

    /** 가까이 있는지 확인. r 이거나, 끝난 상태. 확인 전에 뒤로 가면 그만둔다. */
    private suspend fun verify(qr: TransferQr): Pair<ByteArray?, SendState?> = coroutineScope {
        // 다른 액티비티의 스캐너에서 막 돌아오면 아직 뒤에 있는 것으로 읽힌다.
        foreground.first { it }
        val work = async {
            try {
                link.confirmNearby(qr.publicKey, qr.requestId)?.let { it to null } ?: (null to SendState.Failed(SendFailure.NOT_FOUND))
            } catch (e: ProximityException) {
                null to SendState.Blocked(e.reason)
            }
        }
        val away = async { foreground.first { !it } }
        val result: Pair<ByteArray?, SendState?> = select {
            work.onAwait { it }
            away.onAwait { null to SendState.Failed(SendFailure.ENDED) }
        }
        work.cancel()
        away.cancel()
        result
    }

    private suspend fun upload(qr: TransferQr, userId: String, server: VaultKeyView, secret: ByteArray): SendState {
        val keyId = server.keyId
        val sealed = withContext(vault.io) {
            var master: ByteArray? = null
            try {
                val loaded = vault.keys.load(userId)?.also { master = it } ?: return@withContext null
                val box = VaultTransfer.sealMasterKey(qr.publicKey, secret, userId, qr.requestId, keyId, loaded)
                TransferUpload(keyId, B64u.encode(box.enc), B64u.encode(box.ct))
            } catch (_: Exception) {
                null
            } finally {
                master?.fill(0)
            }
        } ?: return SendState.Failed(SendFailure.DEVICE)
        suspend fun put() = vault.sessions.authorized { vault.api.uploadTransfer(it, qr.requestId, sealed) }
        var r = put()
        // 서버는 받은 것과 같은 값의 PUT 을 성공으로 답한다.
        if (r is ApiResult.NetworkError) r = put()
        // 404 는 만료일 수도, 응답을 잃은 사이(HTTP 클라이언트가 스스로 다시 보낸 때 포함) 새 기기가 받아 간 것일 수도 있다.
        // 받아 갔으면 서버의 「키를 가져간 기기」가 바뀌어 있다.
        if ((r as? ApiResult.Failure)?.status == 404) {
            val now = vault.sessions.authorized { vault.api.overview(it) } as? ApiResult.Ok
                ?: return SendState.Failed(SendFailure.UNCONFIRMED)
            return if (now.value.key?.takenBy != server.takenBy) SendState.Sent else SendState.Failed(SendFailure.ENDED)
        }
        return when {
            r is ApiResult.Ok -> SendState.Sent
            r is ApiResult.Failure && r.error?.code == "key_mismatch" -> SendState.Failed(SendFailure.KEY_DIFFERS)
            r is ApiResult.Failure -> SendState.Failed(SendFailure.ENDED)
            else -> SendState.Failed(SendFailure.UNCONFIRMED)
        }
    }
}

package app.pickleclone.debug

import app.pickleclone.vault.B64u
import app.pickleclone.vault.ProximityException
import app.pickleclone.vault.ProximityLink
import app.pickleclone.vault.ProximityPeer
import app.pickleclone.vault.ProximityService
import app.pickleclone.vault.VaultCryptoException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * 블루투스 대신 challenge·proof 를 글로 복사해 붙여 넣는다(debug 빌드만). 암호 절차는 진짜 구현과 같다.
 * [failure] 를 두면 광고·찾기가 그 까닭으로 실패한다.
 */
class PasteProximityLink(var failure: ProximityException.Reason? = null) : ProximityLink {
    private val shownText = MutableStateFlow<String?>(null)

    /** 상대에게 옮길 글. */
    val shown: StateFlow<String?> = shownText

    private val pasted = Channel<String>(Channel.CONFLATED)

    fun paste(text: String) {
        pasted.trySend(text.trim())
    }

    override suspend fun advertise(serviceUuid: String, service: ProximityService) = run {
        shownText.value = B64u.encode(checkNotNull(service.read(0)))
        for (text in pasted) {
            val proof = B64u.decode(text) ?: continue
            if (service.write(0, proof) {}) break
        }
    }

    override suspend fun scan(serviceUuid: String, exchange: suspend (ProximityPeer) -> Boolean) = run {
        for (text in pasted) {
            val challenge = B64u.decode(text) ?: continue
            val peer = object : ProximityPeer {
                override suspend fun readChallenge() = challenge

                override suspend fun writeProof(proof: ByteArray) {
                    shownText.value = B64u.encode(proof)
                }
            }
            try {
                if (exchange(peer)) break
            } catch (_: VaultCryptoException) {
                // 다른 요청의 글이면 다시 붙여 넣는다.
            }
        }
    }

    private inline fun run(block: () -> Unit) {
        shownText.value = null
        failure?.let { throw ProximityException(it) }
        while (pasted.tryReceive().isSuccess) Unit
        block()
    }
}

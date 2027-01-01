package app.pickleclone.call

import android.content.Context
import android.net.Uri
import android.telecom.DisconnectCause
import android.util.Log
import androidx.core.telecom.CallAttributesCompat
import androidx.core.telecom.CallsManager
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/** 통화를 휴대폰의 시스템 통화로 올려 헤드셋·차량 단추가 끊을 수 있게 한다. 올리지 못해도 통화는 이어진다.
 * 휴대폰 전화를 받아 시스템이 이 통화를 보류하면 끝낸다(마이크가 그 전화를 듣지 않는다). */
class SystemCall(private val context: Context) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    /** 끝내라는 신호. null 이면 통화가 없다. */
    private var end: CompletableDeferred<Unit>? = null

    fun start(name: String, onEnd: (reason: String) -> Unit) {
        if (end != null) return
        val stopping = CompletableDeferred<Unit>().also { end = it }
        scope.launch {
            try {
                val manager = CallsManager(context)
                manager.registerAppWithTelecom(CallsManager.CAPABILITY_BASELINE)
                if (stopping.isCompleted) return@launch
                val attributes = CallAttributesCompat(name, Uri.fromParts("sip", "pickle", null), CallAttributesCompat.DIRECTION_OUTGOING, CallAttributesCompat.CALL_TYPE_AUDIO_CALL)
                // 올리는 중에는 취소하지 않는다: 취소한 통화는 시스템에 거는 중으로 남는다. 다 올라간 뒤 끊는다.
                manager.addCall(attributes, onAnswer = {}, onDisconnect = { onEnd(CallController.REASON_USER) }, onSetActive = {}, onSetInactive = { onEnd(CallController.REASON_PHONE) }) {
                    launch { setActive() }
                    launch {
                        stopping.await()
                        disconnect(DisconnectCause(DisconnectCause.LOCAL))
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w("SystemCall", "시스템 통화로 올리지 못함: ${e.javaClass.simpleName}")
            }
        }
    }

    fun stop() {
        end?.complete(Unit)
        end = null
    }
}

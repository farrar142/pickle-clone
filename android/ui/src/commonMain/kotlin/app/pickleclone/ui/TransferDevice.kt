package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import app.pickleclone.ui.peer.QrScanner
import app.pickleclone.vault.ProximityException
import app.pickleclone.vault.ProximityLink
import app.pickleclone.vault.TransferSignal
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow

enum class TransferRole { HOLDER, NEW_DEVICE }

/** 보관함 키 옮기기가 기기에서 쓰는 것(명세 13). debug 빌드의 가짜와 테스트가 갈아 끼운다. */
interface TransferDevice {
    val link: ProximityLink

    /** 상대의 확인 화면에 보일 모델 이름. */
    val model: String

    val scanner: QrScanner?

    /** 아직 받지 않은 권한이 있어 먼저 까닭을 보여야 하는가. */
    fun needsPermission(role: TransferRole): Boolean = false

    /** 새 기기가 찾는 데 위치 권한이 필요한 옛 안드로이드인가. */
    val scanNeedsLocation: Boolean get() = false

    /** 권한을 받고 블루투스를 확인한다. 쓸 수 있으면 `null`. */
    suspend fun prepare(role: TransferRole): ProximityException.Reason?

    fun hasScreenLock(): Boolean

    fun openSettings(reason: ProximityException.Reason)

    /** 새 기기가 지금 띄운 QR. 가짜 구현만 쓴다. */
    fun qrShown(qr: String?) {}
}

/** null 이면 이 기기의 블루투스([platformTransferDevice])를 쓴다. */
val LocalTransferDevice = staticCompositionLocalOf<TransferDevice?> { null }

/** `transfer.changed` 와 WebSocket 다시 붙음. */
val LocalTransferSignals = staticCompositionLocalOf<Flow<TransferSignal>> { emptyFlow() }

@Composable
internal expect fun platformTransferDevice(): TransferDevice

/** 화면에 있는 동안 화면이 꺼지지 않는다. */
@Composable
internal expect fun KeepScreenOn()

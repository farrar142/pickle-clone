package app.pickleclone.scan

import android.content.Context
import app.pickleclone.ui.peer.QrScanBlocked
import app.pickleclone.ui.peer.QrScanner
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.qr_downloading
import app.pickleclone.ui.resources.qr_no_camera
import app.pickleclone.ui.resources.qr_play_services_old
import app.pickleclone.ui.resources.qr_unavailable
import com.google.mlkit.common.MlKitException
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import org.jetbrains.compose.resources.StringResource

/** 스캐너를 못 쓰는 까닭. 사람이 스스로 닫은 것이면 null. */
fun scanBlockedReason(error: Exception): StringResource? = when ((error as? MlKitException)?.errorCode) {
    // 뒤로 키로 닫으면 스캐너 화면이 결과 없이 끝나고, 라이브러리는 그것을 INTERNAL 실패로 알린다(X 는 CANCELLED).
    MlKitException.CODE_SCANNER_CANCELLED, MlKitException.INTERNAL -> null
    MlKitException.CODE_SCANNER_UNAVAILABLE -> Res.string.qr_downloading
    MlKitException.CODE_SCANNER_GOOGLE_PLAY_SERVICES_VERSION_TOO_OLD -> Res.string.qr_play_services_old
    MlKitException.CODE_SCANNER_CAMERA_PERMISSION_NOT_GRANTED -> Res.string.qr_no_camera
    else -> Res.string.qr_unavailable
}

/** Google code scanner. 카메라 권한 없이 Play 서비스의 화면이 읽는다. */
class GmsQrScanner(private val context: Context) : QrScanner {
    override suspend fun scan(): String? = suspendCancellableCoroutine { continuation ->
        val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
        GmsBarcodeScanning.getClient(context, options).startScan()
            .addOnSuccessListener { continuation.resume(it.rawValue) }
            .addOnCanceledListener { continuation.resume(null) }
            .addOnFailureListener {
                val reason = scanBlockedReason(it)
                if (reason == null) continuation.resume(null) else continuation.resumeWithException(QrScanBlocked(reason, it))
            }
    }
}

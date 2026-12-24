package app.pickleclone.ui.peer

import android.content.Context
import app.pickleclone.R
import com.google.mlkit.common.MlKitException
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** 스캐너를 못 쓰는 까닭. 사람이 스스로 닫은 것이면 null. */
fun scanBlockedReason(error: Exception): Int? = when ((error as? MlKitException)?.errorCode) {
    // 뒤로 키로 닫으면 스캐너 화면이 결과 없이 끝나고, 라이브러리는 그것을 INTERNAL 실패로 알린다(X 는 CANCELLED).
    MlKitException.CODE_SCANNER_CANCELLED, MlKitException.INTERNAL -> null
    MlKitException.CODE_SCANNER_UNAVAILABLE -> R.string.qr_downloading
    MlKitException.CODE_SCANNER_GOOGLE_PLAY_SERVICES_VERSION_TOO_OLD -> R.string.qr_play_services_old
    MlKitException.CODE_SCANNER_CAMERA_PERMISSION_NOT_GRANTED -> R.string.qr_no_camera
    else -> R.string.qr_unavailable
}

/** Google code scanner. 카메라 권한 없이 Play 서비스의 화면이 읽는다. */
class GmsQrScanner(private val context: Context) : QrScanner {
    override suspend fun scan(): String? = suspendCancellableCoroutine { continuation ->
        val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
        GmsBarcodeScanning.getClient(context, options).startScan()
            .addOnSuccessListener { continuation.resume(it.rawValue) }
            .addOnCanceledListener { continuation.resume(null) }
            .addOnFailureListener { if (scanBlockedReason(it) == null) continuation.resume(null) else continuation.resumeWithException(it) }
    }
}

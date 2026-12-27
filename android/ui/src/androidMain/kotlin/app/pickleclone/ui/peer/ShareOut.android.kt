package app.pickleclone.ui.peer

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter

@Composable
internal actual fun rememberShareOut(): ShareOut {
    val context = LocalContext.current
    return remember(context) { AndroidShareOut(context) }
}

private class AndroidShareOut(private val context: Context) : ShareOut {
    override fun copy(text: String) {
        context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("pickle", text))
    }

    override fun share(link: String) {
        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link)
        context.startActivity(Intent.createChooser(send, null))
    }
}

internal actual fun qrCells(value: String): List<BooleanArray>? {
    val matrix = QRCodeWriter().encode(value, BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.MARGIN to 4))
    return List(matrix.width) { x -> BooleanArray(matrix.height) { y -> matrix[x, y] } }
}

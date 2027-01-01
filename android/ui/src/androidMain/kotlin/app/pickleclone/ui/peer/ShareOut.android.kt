package app.pickleclone.ui.peer

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.FileProvider
import java.io.File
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

    override val apps = InviteApp.entries

    override fun send(app: InviteApp, card: ImageBitmap?, message: String) {
        try {
            // Threads 는 공식 작성 주소다. 앱이 있으면 앱이, 없으면 브라우저가 연다.
            context.startActivity(
                if (app == InviteApp.Threads) {
                    Intent(Intent.ACTION_VIEW, Uri.parse("https://www.threads.com/intent/post?text=" + Uri.encode(message)))
                } else {
                    cardIntent(card, message).setPackage(app.id)
                },
            )
        } catch (e: ActivityNotFoundException) {
            invite(card, message)
        }
    }

    override fun invite(card: ImageBitmap?, message: String) {
        if (card == null) return share(message)
        context.startActivity(Intent.createChooser(cardIntent(card, message), null))
    }

    private fun cardIntent(card: ImageBitmap?, message: String): Intent {
        if (card == null) return Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, message)
        // 초대 코드가 든 그림이라 지난 것은 남기지 않는다.
        val file = File(context.cacheDir, "shared/invite").apply { deleteRecursively(); mkdirs() }.resolve("invite.png")
        file.outputStream().use { card.asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, it) }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        val send = Intent(Intent.ACTION_SEND).setType("image/png").putExtra(Intent.EXTRA_STREAM, uri).putExtra(Intent.EXTRA_TEXT, message)
        send.clipData = ClipData.newRawUri(null, uri)
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        return send
    }

    override fun sms(message: String) {
        val send = Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:")).putExtra("sms_body", message)
        try {
            context.startActivity(send)
        } catch (e: ActivityNotFoundException) {
            // 문자 앱이 없으면 공유 창.
            share(message)
        }
    }
}

internal actual fun qrCells(value: String): List<BooleanArray>? {
    val matrix = QRCodeWriter().encode(value, BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.MARGIN to 4))
    return List(matrix.width) { x -> BooleanArray(matrix.height) { y -> matrix[x, y] } }
}

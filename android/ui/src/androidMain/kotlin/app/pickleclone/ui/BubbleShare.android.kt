package app.pickleclone.ui

import android.content.ClipData
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.PixelCopy
import android.widget.Toast
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.FileProvider
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.AttachmentLibrary
import app.pickleclone.protocol.MessageAttachment
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.attach_open_failed
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.jetbrains.compose.resources.getString

@Composable
internal actual fun rememberBubbleShare(library: AttachmentLibrary?): BubbleShare {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    return remember(context, library) { AndroidBubbleShare(context, library, scope) }
}

private class AndroidBubbleShare(private val context: Context, private val library: AttachmentLibrary?, private val scope: CoroutineScope) : BubbleShare {
    override fun text(text: String) = choose(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text))

    override fun files(files: List<MessageAttachment>) {
        val library = library ?: return
        scope.launch {
            val folder = withContext(Dispatchers.IO) { folder() }
            val got = files.mapIndexedNotNull { i, file ->
                // 이름이 같은 파일이 서로 덮지 않게 하나씩 다른 폴더에 둔다.
                val target = File(File(folder, "$i").apply { mkdirs() }, File(file.name).name.takeUnless { it.isBlank() || it == "." || it == ".." } ?: "file")
                target.takeIf { library.download(file.artifactId, it.absolutePath) is ApiResult.Ok }
            }
            if (got.size < files.size) return@launch Toast.makeText(context, getString(Res.string.attach_open_failed), Toast.LENGTH_SHORT).show()
            send(got, files.map { it.mime }.distinct().singleOrNull() ?: "*/*")
        }
    }

    override fun screen() {
        val window = context.activity()?.window ?: return
        val view = window.decorView
        if (view.width == 0 || view.height == 0) return
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        // 메뉴는 다른 창이라 찍히지 않는다.
        PixelCopy.request(window, bitmap, { result ->
            if (result != PixelCopy.SUCCESS) return@request
            scope.launch {
                val file = withContext(Dispatchers.IO) {
                    File(folder(), "screenshot.png").also { out -> out.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) } }
                }
                send(listOf(file), "image/png")
            }
        }, Handler(Looper.getMainLooper()))
    }

    private fun folder() = File(context.cacheDir, "shared/bubble").apply { deleteRecursively(); mkdirs() }

    private fun send(files: List<File>, type: String) {
        val uris = ArrayList<Uri>(files.map { FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", it) })
        val send = if (uris.size == 1) {
            Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, uris[0])
        } else {
            Intent(Intent.ACTION_SEND_MULTIPLE).putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
        }
        send.type = type
        send.clipData = ClipData.newRawUri(null, uris[0]).apply { uris.drop(1).forEach { addItem(ClipData.Item(it)) } }
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        choose(send)
    }

    private fun choose(send: Intent) = context.startActivity(
        Intent.createChooser(send, null)
            // 우리 파일은 우리가 첨부로 받지 않아, 공유 창에서 우리 앱을 뺀다.
            .putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(ComponentName(context.packageName, "app.pickleclone.MainActivity")))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    )
}


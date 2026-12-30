package app.pickleclone.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.webkit.MimeTypeMap
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.FileProvider
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.artifact_save
import app.pickleclone.ui.resources.artifact_save_failed
import app.pickleclone.ui.resources.artifact_saved
import app.pickleclone.ui.resources.artifact_share
import app.pickleclone.ui.resources.open_no_app
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.jetbrains.compose.resources.getString
import org.jetbrains.compose.resources.stringResource

private const val UNKNOWN = "application/octet-stream"

/** 받아 둔 파일. [open] 이 거짓이면 열 앱이 없다. */
internal class Received(val file: File, val name: String, val mime: String) {
    fun uri(context: Context) = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)

    /** 다른 앱에서 연다. 형식을 모르거나 열 앱이 없으면 false. 다른 실패는 던진다. */
    fun open(context: Context): Boolean {
        // 형식을 모르는 채 넘기면 상관없는 앱이 받는다.
        val type = mime.takeUnless { it.isBlank() || it == UNKNOWN || it == "*/*" }
            ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase())?.takeUnless { it == UNKNOWN }
            ?: return false
        return try {
            context.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri(context), type).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK))
            true
        } catch (_: ActivityNotFoundException) {
            false
        }
    }

    fun share(context: Context) {
        val send = Intent(Intent.ACTION_SEND).apply {
            type = mime
            putExtra(Intent.EXTRA_STREAM, uri(context))
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        context.startActivity(Intent.createChooser(send, name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
}

/** 열 앱이 없는 파일의 창(저장·공유). 돌려주는 함수에 파일을 넘기면 뜬다. */
@Composable
internal fun rememberNoAppDialog(): (Received) -> Unit {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var shown by remember { mutableStateOf<Received?>(null) }
    var saving by remember { mutableStateOf<Received?>(null) }
    val saver = rememberLauncherForActivityResult(
        object : ActivityResultContracts.CreateDocument("application/octet-stream") {
            override fun createIntent(context: Context, input: String): Intent =
                super.createIntent(context, input).setType(saving?.mime ?: "application/octet-stream")
        },
    ) { uri ->
        val received = saving
        saving = null
        if (uri == null || received == null) return@rememberLauncherForActivityResult
        scope.launch {
            val ok = withContext(Dispatchers.IO) {
                runCatching { context.contentResolver.openOutputStream(uri)?.use { out -> received.file.inputStream().use { it.copyTo(out) } } != null }.getOrDefault(false)
            }
            Toast.makeText(context, getString(if (ok) Res.string.artifact_saved else Res.string.artifact_save_failed), Toast.LENGTH_SHORT).show()
        }
    }
    shown?.let { received ->
        PickleConfirmDialog(stringResource(Res.string.open_no_app), confirm = null, onConfirm = {}, onDismiss = { shown = null }) {
            PickleButton(stringResource(Res.string.artifact_save), {
                shown = null
                saving = received
                saver.launch(received.name)
            }, Modifier.fillMaxWidth(), ButtonKind.Outline)
            PickleButton(stringResource(Res.string.artifact_share), {
                shown = null
                received.share(context)
            }, Modifier.fillMaxWidth(), ButtonKind.Outline)
        }
    }
    return remember { { received -> shown = received } }
}

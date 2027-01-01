package app.pickleclone.ui

import android.content.Context
import app.pickleclone.ui.resources.artifact_copy_failed
import app.pickleclone.ui.resources.artifact_copied
import android.provider.MediaStore
import android.os.Build
import android.net.Uri
import android.content.pm.PackageManager
import android.content.ContentValues
import android.content.ClipboardManager
import android.content.ClipData
import android.Manifest
import android.content.Intent
import android.widget.Toast
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.FileProvider
import app.pickleclone.protocol.ArchiveEngine
import app.pickleclone.protocol.Artifact
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.artifact_failed
import app.pickleclone.ui.resources.artifact_save_failed
import app.pickleclone.ui.resources.artifact_saved
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.getString

private const val MD_MIME = "text/markdown"

/** 내보낼 파일 자리를 캐시 `shared/` 에 만든다. 이름은 경로 없이 마지막 조각만(서버가 이미 정리했지만 한 번 더). */
internal fun shareFile(context: Context, name: String): File {
    val dir = File(context.cacheDir, "shared").apply { mkdirs() }
    // 지난 공유 파일은 지운다(캐시에 쌓이지 않게).
    dir.listFiles()?.forEach { it.delete() }
    return File(dir, File(name).name.takeUnless { it.isBlank() || it == "." || it == ".." } ?: "document.md")
}

private fun copyFile(context: Context, name: String): File {
    val dir = File(context.cacheDir, "shared/copied").apply { deleteRecursively(); mkdirs() }
    return File(dir, File(name).name.takeUnless { it.isBlank() || it == "." || it == ".." } ?: "document")
}

/** 사진·동영상을 갤러리에 넣는다. 안드로이드 10 부터는 권한 없이 「Pictures」·「Movies」에 넣는다. */
internal fun addToGallery(context: Context, a: Artifact, source: File): Boolean {
    val video = a.mime.startsWith("video/")
    val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, File(a.name).name)
        put(MediaStore.MediaColumns.MIME_TYPE, a.mime)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    val collection = if (video) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
    val resolver = context.contentResolver
    val uri = runCatching { resolver.insert(collection, values) }.getOrNull() ?: return false
    val ok = runCatching { resolver.openOutputStream(uri)?.use { out -> source.inputStream().use { it.copyTo(out) } } != null }.getOrDefault(false)
    if (!ok) {
        runCatching { resolver.delete(uri, null, null) }
        return false
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) resolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
    return true
}

private const val TEXT_COPY_MAX = 100 * 1024

/** 저장 창의 형식을 그 파일의 것으로 한다 — md 가 아닌 파일 이름에 `.md` 가 붙지 않게. */
private class CreateArtifact(private val mime: () -> String?) : ActivityResultContracts.CreateDocument(MD_MIME) {
    override fun createIntent(context: Context, input: String): Intent = super.createIntent(context, input).setType(mime() ?: MD_MIME)
}

/** 보관함·md 시트의 실제 동작: 열기·저장(`CreateDocument`)·공유(`ACTION_SEND` + FileProvider)·링크(Custom Tabs). */
@Composable
actual fun rememberArchiveActions(archive: ArchiveEngine): ArchiveActions {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val openLink = rememberOpenLink()
    val noApp = rememberNoAppDialog()
    var saving by remember { mutableStateOf<Artifact?>(null) }
    var awaitingPermission by remember { mutableStateOf<Artifact?>(null) }
    val toast: suspend (StringResource) -> Unit = { Toast.makeText(context, getString(it), Toast.LENGTH_SHORT).show() }
    val saver = rememberLauncherForActivityResult(CreateArtifact { saving?.mime }) { uri ->
        val a = saving
        saving = null
        if (uri == null || a == null) return@rememberLauncherForActivityResult
        scope.launch {
            // 큰 첨부를 메모리에 올리지 않고 임시 파일을 거쳐 옮긴다.
            val temp = File.createTempFile("save", null, context.cacheDir)
            val ok = try {
                archive.downloadTo(a.id, temp.absolutePath) && withContext(Dispatchers.IO) {
                    runCatching { context.contentResolver.openOutputStream(uri)?.use { out -> temp.inputStream().use { it.copyTo(out) } } != null }.getOrDefault(false)
                }
            } finally {
                temp.delete()
            }
            toast(if (ok) Res.string.artifact_saved else Res.string.artifact_save_failed)
        }
    }
    val intoGallery: (Artifact) -> Unit = { a ->
        scope.launch {
            val temp = File.createTempFile("save", null, context.cacheDir)
            val ok = try {
                archive.downloadTo(a.id, temp.absolutePath) && withContext(Dispatchers.IO) { addToGallery(context, a, temp) }
            } finally {
                temp.delete()
            }
            toast(if (ok) Res.string.artifact_saved else Res.string.artifact_save_failed)
        }
    }
    var denied by remember { mutableStateOf(false) }
    if (denied) {
        SaveDeniedDialog(
            onOpenSettings = { context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) },
            onDismiss = { denied = false },
        )
    }
    // 안드로이드 8·9 만 저장소 권한이 있어야 갤러리에 넣는다.
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val a = awaitingPermission ?: return@rememberLauncherForActivityResult
        awaitingPermission = null
        if (granted) intoGallery(a) else denied = true
    }
    return remember(archive, openLink) {
        /** 받아 둔 파일을 다른 앱에 읽기 권한과 함께 넘길 주소. */
        suspend fun exported(a: Artifact, file: File): Uri? =
            if (archive.downloadTo(a.id, file.absolutePath)) FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file) else null
        ArchiveActions(
            onRefresh = archive::refresh,
            onLoadMore = archive::loadMore,
            onOpen = archive::open,
            onCloseViewer = archive::closeViewer,
            onSave = { a ->
                if (!a.mime.startsWith("image/") && !a.mime.startsWith("video/")) {
                    saving = a
                    saver.launch(a.name)
                } else if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q && context.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
                    awaitingPermission = a
                    permission.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                } else {
                    intoGallery(a)
                }
            },
            onOpenOutside = { a ->
                scope.launch {
                    val file = withContext(Dispatchers.IO) { shareFile(context, a.name) }
                    val received = Received(file, a.name, a.mime)
                    val opened = exported(a, file)?.let { runCatching { received.open(context) }.getOrNull() }
                    if (opened == null) toast(Res.string.artifact_failed) else if (!opened) noApp(received)
                }
            },
            onCopy = { a ->
                scope.launch {
                    // 공유용 파일과 다른 자리에 둔다. 다음 공유가 복사해 둔 것을 지우지 않는다.
                    val file = withContext(Dispatchers.IO) { copyFile(context, a.name) }
                    val uri = exported(a, file)
                    val clip = when {
                        uri == null -> null
                        a.mime.startsWith("text/") && a.size <= TEXT_COPY_MAX -> ClipData.newPlainText(a.name, withContext(Dispatchers.IO) { file.readText() })
                        else -> ClipData.newUri(context.contentResolver, a.name, uri)
                    }
                    val ok = clip != null && runCatching { context.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip) }.isSuccess
                    toast(if (ok) Res.string.artifact_copied else Res.string.artifact_copy_failed)
                }
            },
            onFetch = { a ->
                // 공유용 파일과 다른 자리: 트는 동안 다음 공유가 지우지 않는다.
                val file = withContext(Dispatchers.IO) {
                    val dir = File(context.cacheDir, "shared/played").apply { deleteRecursively(); mkdirs() }
                    File(dir, File(a.name).name.takeUnless { it.isBlank() || it == "." || it == ".." } ?: "video.mp4")
                }
                file.absolutePath.takeIf { archive.downloadTo(a.id, it) }
            },
            onForgetExports = { File(context.cacheDir, "shared").deleteRecursively() },
            onShare = { a ->
                scope.launch {
                    val file = withContext(Dispatchers.IO) { shareFile(context, a.name) }
                    if (!archive.downloadTo(a.id, file.absolutePath)) {
                        toast(Res.string.artifact_failed)
                        return@launch
                    }
                    val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
                    val send = Intent(Intent.ACTION_SEND).apply {
                        type = a.mime
                        putExtra(Intent.EXTRA_STREAM, uri)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    context.startActivity(Intent.createChooser(send, a.name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }
            },
            onOpenLink = openLink,
            onDelete = { archive.delete(it.id) },
        )
    }
}

package app.pickleclone.ui

import platform.Photos.PHAccessLevelAddOnly
import platform.Photos.PHAuthorizationStatusDenied
import platform.Photos.PHAuthorizationStatusRestricted
import platform.UIKit.UIApplication
import platform.UIKit.UIApplicationOpenSettingsURLString
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import app.pickleclone.protocol.ArchiveEngine
import app.pickleclone.protocol.Artifact
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.artifact_failed
import app.pickleclone.ui.resources.artifact_save_failed
import app.pickleclone.ui.resources.artifact_saved
import kotlinx.cinterop.ExperimentalForeignApi
import app.pickleclone.ui.resources.artifact_copied
import app.pickleclone.ui.resources.artifact_copy_failed
import kotlinx.cinterop.BetaInteropApi
import platform.Foundation.NSData
import platform.Foundation.NSString
import platform.Foundation.NSUTF8StringEncoding
import platform.Foundation.dataWithContentsOfFile
import platform.Foundation.stringWithContentsOfFile
import platform.Photos.PHAssetChangeRequest
import platform.Photos.PHPhotoLibrary
import platform.UIKit.UIImage
import platform.UIKit.UIPasteboard
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.getString
import platform.Foundation.NSFileManager
import platform.Foundation.NSTemporaryDirectory
import platform.Foundation.NSURL
import platform.UIKit.UIDocumentPickerDelegateProtocol
import platform.UIKit.UIDocumentPickerViewController
import platform.darwin.NSObject

/** 파일 앱의 내보내기 창. 창은 delegate 를 약하게 잡으므로 이 객체를 화면이 들고 있는다. */
private class Exporter(private val scope: CoroutineScope) : NSObject(), UIDocumentPickerDelegateProtocol {
    private var exporting: NSURL? = null

    override fun documentPicker(controller: UIDocumentPickerViewController, didPickDocumentsAtURLs: List<*>) {
        discard()
        scope.launch { showNotice(getString(Res.string.artifact_saved)) }
    }

    override fun documentPickerWasCancelled(controller: UIDocumentPickerViewController) = discard()

    /** 파일 앱이 사본을 만들었거나 그만뒀으니 임시 파일을 지운다. */
    @OptIn(ExperimentalForeignApi::class)
    private fun discard() {
        exporting?.let { NSFileManager.defaultManager.removeItemAtURL(it, null) }
        exporting = null
    }

    fun export(file: NSURL): Boolean {
        val host = topViewController() ?: return false
        val picker = UIDocumentPickerViewController(forExportingURLs = listOf(file), asCopy = true)
        picker.delegate = this
        exporting = file
        host.presentViewController(picker, animated = true, completion = null)
        return true
    }
}

@OptIn(ExperimentalForeignApi::class)
private fun removeSharedFiles() {
    NSFileManager.defaultManager.removeItemAtPath(NSTemporaryDirectory() + "shared", null)
}

/** 내보낼 파일 자리를 임시 `shared/` 에 만든다. 이름은 마지막 조각만 쓰고, 지난 파일은 지운다. */
@OptIn(ExperimentalForeignApi::class)
internal fun shareFile(name: String): String? {
    val files = NSFileManager.defaultManager
    val dir = NSTemporaryDirectory() + "shared"
    files.removeItemAtPath(dir, null)
    if (!files.createDirectoryAtPath(dir, true, null, null)) return null
    val safe = name.substringAfterLast('/').takeUnless { it.isBlank() || it == "." || it == ".." } ?: "document.md"
    return "$dir/$safe"
}

/** 사진 앱에 넣는다. 처음이면 시스템이 「사진 추가」 권한을 묻는다. [done] 은 아무 스레드에서나 온다. */
@OptIn(ExperimentalForeignApi::class)
private fun addToPhotos(file: NSURL, video: Boolean, done: (Boolean) -> Unit) {
    PHPhotoLibrary.sharedPhotoLibrary().performChanges({
        if (video) PHAssetChangeRequest.creationRequestForAssetFromVideoAtFileURL(file)
        else PHAssetChangeRequest.creationRequestForAssetFromImageAtFileURL(file)
    }) { ok, _ -> done(ok) }
}

/** 사진은 그림으로, 글은 글자로, 나머지는 파일 내용을 클립보드에 둔다. */
@OptIn(ExperimentalForeignApi::class, BetaInteropApi::class)
private fun copyToPasteboard(file: NSURL, mime: String): Boolean {
    val path = file.path ?: return false
    val board = UIPasteboard.generalPasteboard
    if (mime.startsWith("image/")) {
        board.image = UIImage.imageWithContentsOfFile(path) ?: return false
    } else if (mime.startsWith("text/")) {
        board.string = NSString.stringWithContentsOfFile(path, NSUTF8StringEncoding, null) ?: return false
    } else {
        board.setData(NSData.dataWithContentsOfFile(path) ?: return false, forPasteboardType = "public.data")
    }
    return true
}

/** 보관함·md 시트의 실제 동작: 열기·저장(파일 앱)·공유(공유 창)·링크. */
@OptIn(ExperimentalForeignApi::class)
@Composable
actual fun rememberArchiveActions(archive: ArchiveEngine): ArchiveActions {
    val scope = rememberCoroutineScope()
    val openLink = rememberOpenLink()
    val exporter = remember { Exporter(scope) }
    var denied by remember { mutableStateOf(false) }
    if (denied) {
        SaveDeniedDialog(
            onOpenSettings = { NSURL.URLWithString(UIApplicationOpenSettingsURLString)?.let { UIApplication.sharedApplication.openURL(it, emptyMap<Any?, Any>(), null) } },
            onDismiss = { denied = false },
        )
    }
    return remember(archive, openLink) {
        suspend fun download(a: Artifact): NSURL? = shareFile(a.name)?.takeIf { archive.downloadTo(a.id, it) }?.let { NSURL.fileURLWithPath(it) }
        ArchiveActions(
            onRefresh = archive::refresh,
            onLoadMore = archive::loadMore,
            onOpen = archive::open,
            onCloseViewer = archive::closeViewer,
            onSave = { a ->
                scope.launch {
                    val file = download(a)
                    if (file != null && (a.mime.startsWith("image/") || a.mime.startsWith("video/"))) {
                        addToPhotos(file, video = a.mime.startsWith("video/")) { ok ->
                            scope.launch {
                                val status = PHPhotoLibrary.authorizationStatusForAccessLevel(PHAccessLevelAddOnly)
                                if (!ok && (status == PHAuthorizationStatusDenied || status == PHAuthorizationStatusRestricted)) denied = true
                                else showNotice(getString(if (ok) Res.string.artifact_saved else Res.string.artifact_save_failed))
                            }
                        }
                    } else if (file == null || !exporter.export(file)) {
                        showNotice(getString(Res.string.artifact_save_failed))
                    }
                }
            },
            onOpenOutside = { a ->
                scope.launch {
                    val file = download(a)
                    if (file == null) showNotice(getString(Res.string.artifact_failed)) else presentShare(file)
                }
            },
            onCopy = { a ->
                scope.launch {
                    val ok = download(a)?.let { copyToPasteboard(it, a.mime) } == true
                    showNotice(getString(if (ok) Res.string.artifact_copied else Res.string.artifact_copy_failed))
                }
            },
            onFetch = { a ->
                val dir = NSTemporaryDirectory() + "shared/played"
                val files = NSFileManager.defaultManager
                files.removeItemAtPath(dir, null)
                files.createDirectoryAtPath(dir, true, null, null)
                val path = "$dir/${a.id}.${a.name.substringAfterLast('.', "mp4")}"
                path.takeIf { archive.downloadTo(a.id, it) }
            },
            onForgetExports = ::removeSharedFiles,
            onShare = { a ->
                scope.launch {
                    val file = download(a)
                    if (file == null) showNotice(getString(Res.string.artifact_failed)) else presentShare(file)
                }
            },
            onOpenLink = openLink,
            onDelete = { archive.delete(it.id) },
        )
    }
}

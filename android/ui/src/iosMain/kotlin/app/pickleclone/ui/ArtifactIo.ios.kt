package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import app.pickleclone.protocol.ArchiveEngine
import app.pickleclone.protocol.Artifact
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.artifact_failed
import app.pickleclone.ui.resources.artifact_save_failed
import app.pickleclone.ui.resources.artifact_saved
import kotlinx.cinterop.BetaInteropApi
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.getString
import platform.Foundation.NSData
import platform.Foundation.NSFileManager
import platform.Foundation.NSTemporaryDirectory
import platform.Foundation.NSURL
import platform.Foundation.create
import platform.Foundation.writeToURL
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

/** 보낼 파일을 임시 `shared/` 에 쓴다. 이름은 마지막 조각만 쓰고, 지난 파일은 지운다. */
@OptIn(ExperimentalForeignApi::class, BetaInteropApi::class)
private fun writeShareFile(name: String, bytes: ByteArray): NSURL? {
    val files = NSFileManager.defaultManager
    val dir = NSTemporaryDirectory() + "shared"
    files.removeItemAtPath(dir, null)
    if (!files.createDirectoryAtPath(dir, true, null, null)) return null
    val safe = name.substringAfterLast('/').takeUnless { it.isBlank() || it == "." || it == ".." } ?: "document.md"
    val url = NSURL.fileURLWithPath("$dir/$safe")
    val data = if (bytes.isEmpty()) NSData() else bytes.usePinned { NSData.create(bytes = it.addressOf(0), length = bytes.size.toULong()) }
    return url.takeIf { data.writeToURL(it, atomically = true) }
}

/** 보관함·md 시트의 실제 동작: 열기·저장(파일 앱)·공유(공유 창)·링크. */
@Composable
actual fun rememberArchiveActions(archive: ArchiveEngine): ArchiveActions {
    val scope = rememberCoroutineScope()
    val openLink = rememberOpenLink()
    val exporter = remember { Exporter(scope) }
    return remember(archive, openLink) {
        suspend fun download(a: Artifact): NSURL? = archive.download(a.id)?.let { writeShareFile(a.name, it) }
        ArchiveActions(
            onRefresh = archive::refresh,
            onLoadMore = archive::loadMore,
            onOpen = archive::open,
            onCloseViewer = archive::closeViewer,
            onSave = { a ->
                scope.launch {
                    val file = download(a)
                    if (file == null || !exporter.export(file)) showNotice(getString(Res.string.artifact_save_failed))
                }
            },
            onShare = { a ->
                scope.launch {
                    val file = download(a)
                    if (file == null) showNotice(getString(Res.string.artifact_failed)) else presentShare(file)
                }
            },
            onOpenLink = openLink,
        )
    }
}

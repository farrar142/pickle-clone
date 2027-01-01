@file:OptIn(ExperimentalForeignApi::class)

package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.AttachmentLibrary
import app.pickleclone.protocol.MessageAttachment
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.attach_open_failed
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.getString
import platform.Foundation.NSFileManager
import platform.Foundation.NSTemporaryDirectory
import platform.Foundation.NSURL
import platform.UIKit.UIGraphicsImageRenderer

@Composable
internal actual fun rememberBubbleShare(library: AttachmentLibrary?): BubbleShare {
    val scope = rememberCoroutineScope()
    return remember(library) { IosBubbleShare(library, scope) }
}

private const val MENU_GONE_MS = 300L

private class IosBubbleShare(private val library: AttachmentLibrary?, private val scope: CoroutineScope) : BubbleShare {
    override fun text(text: String) = presentShare(text)

    override fun files(files: List<MessageAttachment>) {
        val library = library ?: return
        scope.launch {
            val folder = NSTemporaryDirectory() + "shared-bubble"
            NSFileManager.defaultManager.removeItemAtPath(folder, error = null)
            val got = files.mapIndexedNotNull { i, file ->
                NSFileManager.defaultManager.createDirectoryAtPath("$folder/$i", withIntermediateDirectories = true, attributes = null, error = null)
                val name = file.name.substringAfterLast('/').takeUnless { it.isBlank() || it == "." || it == ".." } ?: "file"
                val path = "$folder/$i/$name"
                NSURL.fileURLWithPath(path).takeIf { library.download(file.artifactId, path) is ApiResult.Ok }
            }
            if (got.size < files.size) return@launch showNotice(getString(Res.string.attach_open_failed))
            presentShareAll(got)
        }
    }

    override fun screen() {
        scope.launch {
            // 누른 메뉴가 사라진 뒤에 찍는다.
            delay(MENU_GONE_MS)
            val window = appWindows().firstOrNull { it.isKeyWindow() } ?: return@launch
            val image = UIGraphicsImageRenderer(bounds = window.bounds).imageWithActions { _ ->
                window.drawViewHierarchyInRect(window.bounds, afterScreenUpdates = true)
            }
            presentShare(image)
        }
    }
}

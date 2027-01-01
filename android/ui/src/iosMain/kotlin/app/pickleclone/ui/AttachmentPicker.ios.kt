package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.AttachmentLibrary
import app.pickleclone.protocol.MessageAttachment
import app.pickleclone.protocol.PickSource
import app.pickleclone.protocol.PickedFile
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.attach_deleted_notice
import app.pickleclone.ui.resources.attach_open_failed
import app.pickleclone.ui.resources.camera_blocked
import app.pickleclone.ui.resources.camera_close
import app.pickleclone.ui.resources.camera_failed
import app.pickleclone.ui.resources.camera_open_settings
import kotlin.coroutines.resume
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.readBytes
import kotlinx.cinterop.useContents
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import org.jetbrains.compose.resources.getString
import platform.AVFoundation.AVAuthorizationStatusAuthorized
import platform.AVFoundation.AVAuthorizationStatusNotDetermined
import platform.AVFoundation.AVCaptureDevice
import platform.AVFoundation.AVMediaTypeVideo
import platform.AVFoundation.authorizationStatusForMediaType
import platform.AVFoundation.requestAccessForMediaType
import platform.CoreGraphics.CGRectMake
import platform.CoreGraphics.CGSizeMake
import platform.Foundation.*
import platform.PhotosUI.*
import platform.UIKit.*
import platform.UniformTypeIdentifiers.*
import platform.darwin.NSObject
import platform.darwin.dispatch_async
import platform.darwin.dispatch_get_main_queue

private const val LONG_SIDE = 1600.0
private const val PHOTO_BYTES = 400 * 1024
private const val THUMB_SIDE = 320.0
private const val THUMB_BYTES = 128 * 1024
private const val OCTET = "application/octet-stream"
private const val GIF = "image/gif"
private const val GIF_TYPE = "com.compuserve.gif"
private const val IMAGE_TYPE = "public.image"
private const val MOVIE_TYPE = "public.movie"
private val CONVERTED = setOf("image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "image/avif")

/** 고르기 창은 delegate 를 약하게 잡으므로 이 객체를 화면이 들고 있는다. */
private class PickerDelegate(private val onPicked: (List<PickSource>) -> Unit) :
    NSObject(), PHPickerViewControllerDelegateProtocol, UIDocumentPickerDelegateProtocol,
    UIImagePickerControllerDelegateProtocol, UINavigationControllerDelegateProtocol {
    override fun imagePickerController(picker: UIImagePickerController, didFinishPickingMediaWithInfo: Map<Any?, *>) {
        picker.dismissViewControllerAnimated(true, completion = null)
        val image = didFinishPickingMediaWithInfo[UIImagePickerControllerOriginalImage] as? UIImage ?: return
        onPicked(listOf(shotSource(image)))
    }

    override fun imagePickerControllerDidCancel(picker: UIImagePickerController) {
        picker.dismissViewControllerAnimated(true, completion = null)
    }

    override fun picker(picker: PHPickerViewController, didFinishPicking: List<*>) {
        picker.dismissViewControllerAnimated(true, completion = null)
        val sources = didFinishPicking.filterIsInstance<PHPickerResult>().map { photoSource(it.itemProvider) }
        if (sources.isNotEmpty()) onPicked(sources)
    }

    override fun documentPicker(controller: UIDocumentPickerViewController, didPickDocumentsAtURLs: List<*>) {
        val sources = didPickDocumentsAtURLs.filterIsInstance<NSURL>().map(::fileSource)
        if (sources.isNotEmpty()) onPicked(sources)
    }
}

@Composable
actual fun rememberAttachmentPicker(onPicked: (List<PickSource>) -> Unit): AttachmentPicker {
    val picked by rememberUpdatedState(onPicked)
    val delegate = remember { PickerDelegate { picked(it) } }
    val scope = rememberCoroutineScope()
    return remember(delegate) {
        object : AttachmentPicker {
            override fun photos(remaining: Int) {
                val host = topViewController() ?: return
                val configuration = PHPickerConfiguration()
                configuration.filter = PHPickerFilter.anyFilterMatchingSubfilters(listOf(PHPickerFilter.imagesFilter, PHPickerFilter.videosFilter))
                configuration.selectionLimit = remaining.toLong()
                val picker = PHPickerViewController(configuration = configuration)
                picker.delegate = delegate
                host.presentViewController(picker, animated = true, completion = null)
            }

            override fun files(remaining: Int) {
                val host = topViewController() ?: return
                // 사본을 받는다: 원본 자리의 권한을 따로 쥐지 않아도 된다.
                val picker = UIDocumentPickerViewController(forOpeningContentTypes = listOf(UTTypeItem), asCopy = true)
                picker.allowsMultipleSelection = true
                picker.delegate = delegate
                host.presentViewController(picker, animated = true, completion = null)
            }

            override fun camera(remaining: Int) {
                when (AVCaptureDevice.authorizationStatusForMediaType(AVMediaTypeVideo)) {
                    AVAuthorizationStatusAuthorized -> shoot()
                    AVAuthorizationStatusNotDetermined -> AVCaptureDevice.requestAccessForMediaType(AVMediaTypeVideo) { granted ->
                        dispatch_async(dispatch_get_main_queue()) { if (granted) shoot() else blocked() }
                    }
                    else -> blocked()
                }
            }

            private fun shoot() {
                val host = topViewController() ?: return
                val camera = UIImagePickerControllerSourceType.UIImagePickerControllerSourceTypeCamera
                if (!UIImagePickerController.isSourceTypeAvailable(camera)) {
                    scope.launch { showNotice(getString(Res.string.camera_failed)) }
                    return
                }
                val picker = UIImagePickerController()
                picker.sourceType = camera
                picker.delegate = delegate
                host.presentViewController(picker, animated = true, completion = null)
            }

            /** 카메라를 거절한 뒤에는 설정에서만 켤 수 있다. */
            private fun blocked() {
                scope.launch {
                    val message = getString(Res.string.camera_blocked)
                    val settings = getString(Res.string.camera_open_settings)
                    val close = getString(Res.string.camera_close)
                    val host = topViewController() ?: return@launch
                    val alert = UIAlertController.alertControllerWithTitle(null, message, UIAlertControllerStyleAlert)
                    alert.addAction(UIAlertAction.actionWithTitle(close, UIAlertActionStyleCancel, null))
                    alert.addAction(
                        UIAlertAction.actionWithTitle(settings, UIAlertActionStyleDefault) { _ ->
                            NSURL.URLWithString(UIApplicationOpenSettingsURLString)?.let { UIApplication.sharedApplication.openURL(it, emptyMap<Any?, Any>(), null) }
                        },
                    )
                    host.presentViewController(alert, animated = true, completion = null)
                }
            }
        }
    }
}

@OptIn(ExperimentalForeignApi::class)
private fun shotSource(image: UIImage) = PickSource("photo.jpg", "image/jpeg") { max ->
    val path = attachPath()
    val written = path != null && UIImageJPEGRepresentation(image, 0.95)?.writeToFile(path, atomically = true) == true
    if (written) prepare(path!!, "photo.jpg", "image/jpeg", max) else null
}

@OptIn(ExperimentalForeignApi::class)
private fun photoSource(provider: NSItemProvider): PickSource {
    val gif = provider.hasItemConformingToTypeIdentifier(GIF_TYPE)
    val name = provider.suggestedName?.takeIf { it.isNotBlank() } ?: "photo"
    if (provider.hasItemConformingToTypeIdentifier(MOVIE_TYPE)) {
        return videoSource("$name.mov") { path ->
            suspendCancellableCoroutine { waiting ->
                provider.loadFileRepresentationForTypeIdentifier(MOVIE_TYPE) { url, _ ->
                    waiting.resume(url?.path?.let { NSFileManager.defaultManager.copyItemAtPath(it, path, null) } == true)
                }
            }
        }
    }
    return PickSource(if (gif) "$name.gif" else "$name.jpg", if (gif) GIF else "image/jpeg") { max ->
        val path = attachPath()
        // 받은 파일은 이 블록 안에서만 있어 바로 옮긴다.
        val copied = path != null && suspendCancellableCoroutine<Boolean> { waiting ->
            provider.loadFileRepresentationForTypeIdentifier(if (gif) GIF_TYPE else IMAGE_TYPE) { url, _ ->
                waiting.resume(url?.path?.let { NSFileManager.defaultManager.copyItemAtPath(it, path, null) } == true)
            }
        }
        if (copied) prepare(path!!, if (gif) "$name.gif" else name, if (gif) GIF else "image/jpeg", max) else null
    }
}

@OptIn(ExperimentalForeignApi::class)
internal fun fileSource(url: NSURL): PickSource {
    val name = url.lastPathComponent ?: "file"
    val mime = UTType.typeWithFilenameExtension(name.substringAfterLast('.', ""))?.preferredMIMEType ?: OCTET
    if (mime.startsWith("video/")) {
        return videoSource(name) { path ->
            val from = url.path
            from != null && NSFileManager.defaultManager.copyItemAtPath(from, path, null)
        }
    }
    return PickSource(name, mime) { max ->
        val from = url.path
        val path = attachPath()
        val moved = from != null && path != null && NSFileManager.defaultManager.moveItemAtPath(from, path, null)
        if (moved) prepare(path!!, name, mime, max) else null
    }
}

/** [copy] 가 원본을 옮기면 정책대로 줄이고 원본 사본은 지운다. */
@OptIn(ExperimentalForeignApi::class)
private fun videoSource(name: String, copy: suspend (path: String) -> Boolean): PickSource {
    val extension = name.substringAfterLast('.', "mov")
    return PickSource(name, "video/quicktime", video = { policy ->
        // AVFoundation 은 확장자로 컨테이너를 알아본다.
        val from = attachPath()?.let { "$it.$extension" }
        val out = attachPath()?.let { "$it.mp4" }
        if (from == null || out == null || !copy(from)) {
            null
        } else {
            var done = false
            try {
                if (!shrinkVideo(from, out, policy)) {
                    null
                } else {
                    val result = smallerVideo(sizeOf(from), out, ::sizeOf) { "$out.copy.mp4".takeIf { copyVideo(from, it) } }
                    if (result != out) NSFileManager.defaultManager.removeItemAtPath(out, null)
                    done = true
                    val preview = withContext(Dispatchers.IO) { firstFrame(result)?.let { thumbnailOf(it) } }
                    PickedFile(result, name.substringBeforeLast('.').ifBlank { "video" } + ".mp4", "video/mp4", sizeOf(result), preview)
                }
            } finally {
                NSFileManager.defaultManager.removeItemAtPath(from, null)
                if (!done) NSFileManager.defaultManager.removeItemAtPath(out, null)
            }
        }
    }) { null }
}

private var attachDirReady = false

/** 고른 것을 둘 새 자리. 지난 프로세스가 남긴 것은 처음 쓸 때 지운다. 부르는 쪽은 메인 스레드다. */
@OptIn(ExperimentalForeignApi::class)
private fun attachPath(): String? {
    val files = NSFileManager.defaultManager
    val dir = NSTemporaryDirectory() + "attach"
    if (!attachDirReady) {
        files.removeItemAtPath(dir, null)
        attachDirReady = true
    }
    if (!files.createDirectoryAtPath(dir, true, null, null)) return null
    return "$dir/${NSUUID().UUIDString}"
}

@OptIn(ExperimentalForeignApi::class)
private fun sizeOf(path: String): Long =
    (NSFileManager.defaultManager.attributesOfItemAtPath(path, null)?.get(NSFileSize) as? NSNumber)?.longLongValue ?: 0L

/** [path] 에 옮겨 둔 것을 올릴 꼴로 만든다. 한도를 넘으면 크기만 알린다. */
@OptIn(ExperimentalForeignApi::class)
private suspend fun prepare(path: String, name: String, mime: String, maxBytes: Long): PickedFile? = withContext(Dispatchers.IO) {
    val size = sizeOf(path)
    if (size > maxBytes) return@withContext PickedFile(path, name, mime, size)
    val result = when (mime) {
        in CONVERTED -> shrink(path, name)
        GIF -> PickedFile(path, name, mime, size, imageAt(path)?.let { thumbnailOf(it) })
        else -> PickedFile(path, name, mime, size)
    }
    if (result == null) NSFileManager.defaultManager.removeItemAtPath(path, null)
    result
}

private fun imageAt(path: String): UIImage? = runCatching { UIImage(contentsOfFile = path) }.getOrNull()

/** 사진을 긴 변 1600px JPEG 로 다시 그려 위치·기기 정보를 없앤다. 못 읽으면 null(원본을 올리지 않는다). */
@OptIn(ExperimentalForeignApi::class)
internal fun shrink(path: String, name: String): PickedFile? {
    val image = imageAt(path) ?: return null
    val drawn = redraw(image, LONG_SIDE) ?: return null
    val data = jpeg(drawn, PHOTO_BYTES) ?: return null
    if (!data.writeToFile(path, atomically = true)) return null
    val jpegName = name.substringBeforeLast('.').ifBlank { "photo" } + ".jpg"
    return PickedFile(path, jpegName, "image/jpeg", data.length.toLong(), thumbnailOf(drawn))
}

/** 찍은 방향대로 세우고 긴 변을 [side] 이하로 줄여 흰 바탕에 다시 그린다. */
@OptIn(ExperimentalForeignApi::class)
private fun redraw(image: UIImage, side: Double): UIImage? {
    val (width, height) = image.size.useContents { width * image.scale to height * image.scale }
    if (width <= 0.0 || height <= 0.0) return null
    val scale = minOf(1.0, side / maxOf(width, height))
    val w = (width * scale).coerceAtLeast(1.0)
    val h = (height * scale).coerceAtLeast(1.0)
    val format = UIGraphicsImageRendererFormat()
    format.scale = 1.0
    format.opaque = true
    return UIGraphicsImageRenderer(size = CGSizeMake(w, h), format = format).imageWithActions { context ->
        UIColor.whiteColor.setFill()
        context?.fillRect(CGRectMake(0.0, 0.0, w, h))
        image.drawInRect(CGRectMake(0.0, 0.0, w, h))
    }
}

/** [limit] 를 넘으면 품질을 낮춘다. */
private fun jpeg(image: UIImage, limit: Int): NSData? {
    var quality = 0.8
    while (true) {
        val data = UIImageJPEGRepresentation(image, quality) ?: return null
        if (data.length.toLong() <= limit || quality <= 0.3) return data
        quality -= 0.1
    }
}

@OptIn(ExperimentalForeignApi::class)
private fun thumbnailOf(image: UIImage): ByteArray? {
    val data = redraw(image, THUMB_SIDE)?.let { jpeg(it, THUMB_BYTES) } ?: return null
    val length = data.length.toInt()
    if (length == 0 || length > THUMB_BYTES) return null
    return data.bytes?.readBytes(length)
}

@Composable
actual fun rememberAttachmentOpener(library: AttachmentLibrary): (MessageAttachment) -> Unit {
    val scope = rememberCoroutineScope()
    return remember(library) {
        { file ->
            scope.launch {
                val path = shareFile(file.name)
                val result = path?.let { library.download(file.artifactId, it) }
                if (path != null && result is ApiResult.Ok) {
                    presentShare(NSURL.fileURLWithPath(path))
                } else {
                    val gone = (result as? ApiResult.Failure)?.status == 410
                    showNotice(getString(if (gone) Res.string.attach_deleted_notice else Res.string.attach_open_failed))
                }
            }
        }
    }
}

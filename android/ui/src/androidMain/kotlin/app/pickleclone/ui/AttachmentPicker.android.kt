package app.pickleclone.ui

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.FileProvider
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.AttachmentLibrary
import app.pickleclone.protocol.MessageAttachment
import app.pickleclone.protocol.PickSource
import app.pickleclone.protocol.PickedFile
import app.pickleclone.protocol.VideoPolicy
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.attach_deleted_notice
import app.pickleclone.ui.resources.attach_open_failed
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.jetbrains.compose.resources.getString

private const val PHOTO_MAX = 20
private const val LONG_SIDE = 1600
private const val PHOTO_BYTES = 400 * 1024
private const val THUMB_SIDE = 320
private const val THUMB_BYTES = 128 * 1024
private const val OCTET = "application/octet-stream"
private const val GIF = "image/gif"
private val CONVERTED = setOf("image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "image/avif")

@Composable
actual fun rememberAttachmentPicker(onPicked: (List<PickSource>) -> Unit): AttachmentPicker {
    val context = LocalContext.current.applicationContext
    val picked by rememberUpdatedState(onPicked)
    val receive: (List<Uri>) -> Unit = { uris -> if (uris.isNotEmpty()) picked(uris.map { sourceOf(context, it) }) }
    // 사진 고르기가 없는 기기는 계약이 문서 고르기로 넘긴다. 넘게 고른 것은 상자가 잘라 낸다.
    val one = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { receive(listOfNotNull(it)) }
    val many = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(PHOTO_MAX)) { receive(it) }
    val documents = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { receive(it) }
    var shooting by remember { mutableStateOf(false) }
    if (shooting) {
        CameraCapture(
            target = { File(attachDir(context), "shot-${UUID.randomUUID()}.jpg") },
            onShot = { shot ->
                shooting = false
                picked(listOf(shotSource(context, shot)))
            },
            onClose = { shooting = false },
        )
    }
    return remember(one, many, documents) {
        object : AttachmentPicker {
            override fun photos(remaining: Int) {
                val request = PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo)
                if (remaining == 1) one.launch(request) else many.launch(request)
            }

            override fun files(remaining: Int) = documents.launch(arrayOf("*/*"))

            override fun camera(remaining: Int) {
                shooting = true
            }
        }
    }
}

/**
 * 다른 앱이 공유한 것. `content://` 만 읽는다: 우리 파일 주소나 `file://` 을 넘겨 앱의 것을 첨부하게 만들 수 없다.
 */
fun sharedSources(context: Context, uris: List<Uri>): List<PickSource> = uris
    .filter { it.scheme == "content" && it.authority?.substringAfter('@')?.startsWith(context.packageName) == false }
    .map { sourceOf(context.applicationContext, it) }

private fun sourceOf(context: Context, uri: Uri): PickSource {
    val resolver = context.contentResolver
    val name = runCatching {
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
    }.getOrNull()?.takeIf { it.isNotBlank() } ?: uri.lastPathSegment?.substringAfterLast('/') ?: "file"
    val mime = resolver.getType(uri) ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: OCTET
    val video: (suspend (VideoPolicy) -> PickedFile?)? = if (mime.startsWith("video/")) ({ policy -> loadVideo(context, uri, name, policy) }) else null
    return PickSource(name, mime, video) { max -> load(context, uri, name, mime, max) }
}

/** 찍은 원본은 줄인 사본을 만든 뒤 지운다. */
private fun shotSource(context: Context, shot: File) = PickSource("photo.jpg", "image/jpeg") { max ->
    load(context, Uri.fromFile(shot), "photo.jpg", "image/jpeg", max).also { shot.delete() }
}

private suspend fun loadVideo(context: Context, uri: Uri, name: String, policy: VideoPolicy): PickedFile? {
    val out = File(withContext(Dispatchers.IO) { attachDir(context) }, "${UUID.randomUUID()}.mp4")
    var done = false
    try {
        if (!shrinkVideo(context, uri, out, policy)) return null
        val copy = File(out.parentFile, "${UUID.randomUUID()}.mp4")
        val original = withContext(Dispatchers.IO) { runCatching { context.contentResolver.openAssetFileDescriptor(uri, "r")?.use { it.length } }.getOrNull() ?: -1L }
        val result = smallerVideo(original, out, File::length) { copy.takeIf { copyVideo(context, uri, it) } }
        if (result != copy) copy.delete() else out.delete()
        val preview = withContext(Dispatchers.IO) { firstFrame(result)?.let(::thumbnailOf) }
        done = true
        return PickedFile(result.path, name.substringBeforeLast('.').ifBlank { "video" } + ".mp4", "video/mp4", result.length(), preview)
    } finally {
        if (!done) out.delete()
    }
}

private var attachDirReady = false

/** 고른 것을 두는 곳. 지난 프로세스가 남긴 것은 처음 쓸 때 지운다. */
@Synchronized
private fun attachDir(context: Context): File {
    val dir = File(context.cacheDir, "attach")
    if (!attachDirReady) {
        dir.deleteRecursively()
        attachDirReady = true
    }
    return dir.apply { mkdirs() }
}

private suspend fun load(context: Context, uri: Uri, name: String, mime: String, maxBytes: Long): PickedFile? = withContext(Dispatchers.IO) {
    val file = File(attachDir(context), UUID.randomUUID().toString())
    var done = false
    try {
        var total = 0L
        val input = context.contentResolver.openInputStream(uri) ?: return@withContext null
        input.use { source ->
            file.outputStream().use { out ->
                val buffer = ByteArray(64 * 1024)
                while (total <= maxBytes) {
                    ensureActive()
                    val n = source.read(buffer)
                    if (n < 0) break
                    total += n
                    out.write(buffer, 0, n)
                }
            }
        }
        // 한도를 넘으면 다 옮기지 않는다. 크기만 알리고 파일은 상자가 버린다.
        if (total > maxBytes) {
            done = true
            return@withContext PickedFile(file.path, name, mime, total)
        }
        val result = when (mime) {
            in CONVERTED -> shrink(file, name)
            GIF -> PickedFile(file.path, name, mime, total, decodeUpright(file, THUMB_SIDE)?.let(::thumbnailOf))
            else -> PickedFile(file.path, name, mime, total)
        }
        done = result != null
        result
    } finally {
        if (!done) file.delete()
    }
}

/** 사진을 긴 변 1600px JPEG 로 다시 써 위치·기기 정보를 없앤다. 못 읽으면 null(원본을 올리지 않는다). */
internal fun shrink(file: File, name: String): PickedFile? {
    val bitmap = decodeUpright(file, LONG_SIDE) ?: return null
    file.writeBytes(jpeg(bitmap, PHOTO_BYTES))
    val jpegName = name.substringBeforeLast('.').ifBlank { "photo" } + ".jpg"
    return PickedFile(file.path, jpegName, "image/jpeg", file.length(), thumbnailOf(bitmap))
}

/** 찍은 방향대로 세우고 긴 변을 [side] 이하로 줄인 그림. */
private fun decodeUpright(file: File, side: Int): Bitmap? = runCatching {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
            val scale = side.toFloat() / maxOf(info.size.width, info.size.height)
            if (scale < 1f) decoder.setTargetSize((info.size.width * scale).roundToInt().coerceAtLeast(1), (info.size.height * scale).roundToInt().coerceAtLeast(1))
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        }
    } else {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, bounds)
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= side) sample *= 2
        val decoded = BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample }) ?: return@runCatching null
        val scale = minOf(1f, side.toFloat() / maxOf(decoded.width, decoded.height))
        val matrix = Matrix().apply {
            postScale(scale, scale)
            when (ExifInterface(file.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
                ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> postScale(-1f, 1f)
                ExifInterface.ORIENTATION_ROTATE_180 -> postRotate(180f)
                ExifInterface.ORIENTATION_FLIP_VERTICAL -> postScale(1f, -1f)
                ExifInterface.ORIENTATION_TRANSPOSE -> { postRotate(90f); postScale(-1f, 1f) }
                ExifInterface.ORIENTATION_ROTATE_90 -> postRotate(90f)
                ExifInterface.ORIENTATION_TRANSVERSE -> { postRotate(270f); postScale(-1f, 1f) }
                ExifInterface.ORIENTATION_ROTATE_270 -> postRotate(270f)
            }
        }
        Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
    }
}.getOrNull()

/** [limit] 를 넘으면 품질을 낮춘다. JPEG 에는 투명이 없어 흰 바탕에 그린다. */
private fun jpeg(bitmap: Bitmap, limit: Int): ByteArray {
    val flat = if (!bitmap.hasAlpha()) bitmap else Bitmap.createBitmap(bitmap.width, bitmap.height, Bitmap.Config.ARGB_8888).also {
        Canvas(it).apply {
            drawColor(Color.WHITE)
            drawBitmap(bitmap, 0f, 0f, null)
        }
    }
    var quality = 80
    while (true) {
        val out = ByteArrayOutputStream()
        flat.compress(Bitmap.CompressFormat.JPEG, quality, out)
        if (out.size() <= limit || quality <= 30) return out.toByteArray()
        quality -= 10
    }
}

private fun thumbnailOf(bitmap: Bitmap): ByteArray? {
    val scale = minOf(1f, THUMB_SIDE.toFloat() / maxOf(bitmap.width, bitmap.height))
    val small = Bitmap.createScaledBitmap(bitmap, (bitmap.width * scale).roundToInt().coerceAtLeast(1), (bitmap.height * scale).roundToInt().coerceAtLeast(1), true)
    return jpeg(small, THUMB_BYTES).takeIf { it.size <= THUMB_BYTES }
}

@Composable
actual fun rememberAttachmentOpener(library: AttachmentLibrary): (MessageAttachment) -> Unit {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val noApp = rememberNoAppDialog()
    return remember(library, context) {
        { file ->
            scope.launch {
                val target = withContext(Dispatchers.IO) { shareFile(context, file.name) }
                val result = library.download(file.artifactId, target.absolutePath)
                val received = Received(target, file.name, file.mime)
                val opened = if (result is ApiResult.Ok) runCatching { received.open(context) }.getOrNull() else null
                if (opened == false) noApp(received)
                if (opened == null) {
                    val gone = (result as? ApiResult.Failure)?.status == 410
                    Toast.makeText(context, getString(if (gone) Res.string.attach_deleted_notice else Res.string.attach_open_failed), Toast.LENGTH_SHORT).show()
                }
            }
        }
    }
}

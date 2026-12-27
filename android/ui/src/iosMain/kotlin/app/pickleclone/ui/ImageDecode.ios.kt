package app.pickleclone.ui

import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.toComposeImageBitmap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.jetbrains.skia.Image

internal actual suspend fun decodeImage(bytes: ByteArray, maxSide: Int): ImageBitmap? = withContext(Dispatchers.Default) {
    val image = runCatching { Image.makeFromEncoded(bytes) }.getOrNull() ?: return@withContext null
    if (image.width !in 1..maxSide || image.height !in 1..maxSide) return@withContext null
    image.toComposeImageBitmap()
}

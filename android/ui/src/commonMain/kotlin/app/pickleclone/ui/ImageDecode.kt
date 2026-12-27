package app.pickleclone.ui

import androidx.compose.ui.graphics.ImageBitmap

/** 그림이 아니거나 한 변이 [maxSide] 를 넘으면 null. */
internal expect suspend fun decodeImage(bytes: ByteArray, maxSide: Int): ImageBitmap?

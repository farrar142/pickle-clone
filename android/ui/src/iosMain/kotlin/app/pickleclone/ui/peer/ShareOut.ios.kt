package app.pickleclone.ui.peer

import androidx.compose.runtime.Composable
import platform.UIKit.UIPasteboard

/** 공유 창과 QR 은 #992 에서 채운다. */
private val out = object : ShareOut {
    override fun copy(text: String) {
        UIPasteboard.generalPasteboard.string = text
    }

    override fun share(link: String) = Unit
}

@Composable
internal actual fun rememberShareOut(): ShareOut = out

internal actual fun qrCells(value: String): List<BooleanArray>? = null

package app.pickleclone.ui.peer

import androidx.compose.runtime.Composable
import app.pickleclone.ui.presentShare
import platform.UIKit.UIPasteboard

/** QR 은 #992 의 연락처 묶음에서 채운다. */
private val out = object : ShareOut {
    override fun copy(text: String) {
        UIPasteboard.generalPasteboard.string = text
    }

    override fun share(link: String) = presentShare(link)
}

@Composable
internal actual fun rememberShareOut(): ShareOut = out

internal actual fun qrCells(value: String): List<BooleanArray>? = null

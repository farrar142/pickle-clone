package app.pickleclone.ui.peer

import androidx.compose.runtime.Composable
import app.pickleclone.ui.presentShare
import platform.UIKit.UIPasteboard

private val out = object : ShareOut {
    override fun copy(text: String) {
        UIPasteboard.generalPasteboard.string = text
    }

    override fun share(link: String) = presentShare(link)
}

@Composable
internal actual fun rememberShareOut(): ShareOut = out

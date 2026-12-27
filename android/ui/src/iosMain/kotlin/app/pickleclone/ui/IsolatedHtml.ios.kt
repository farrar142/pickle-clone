package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import platform.Foundation.NSURL
import platform.UIKit.UIApplication

// 격리 WKWebView 는 아이폰 보관함(#992)에서 채운다.
@Composable
internal actual fun IsolatedHtml(html: String, onLink: (String) -> Unit) = Unit

@Composable
actual fun rememberOpenLink(): (String) -> Unit = remember {
    { url ->
        val target = NSURL.URLWithString(url)
        if (target != null && target.scheme?.lowercase() in setOf("http", "https")) {
            UIApplication.sharedApplication.openURL(target, emptyMap<Any?, Any>(), null)
        }
    }
}

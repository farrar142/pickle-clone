package app.pickleclone.ui.live

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import app.pickleclone.live.LiveCall
import app.pickleclone.protocol.LivePageLoad
import app.pickleclone.protocol.LiveViewEngine

/** 아이폰의 직접 조작 웹 뷰는 #992 에서 채운다. 그때까지 앱은 `LIVE_URL` 을 비워 화면을 열지 않는다. */
@Composable
internal actual fun rememberLivePage(key: Any, allowed: (String) -> Boolean): LivePage = remember(key) {
    object : LivePage {
        @Composable
        override fun View(engine: LiveViewEngine, page: LivePageLoad, modifier: Modifier) = Unit

        override fun call(call: LiveCall, then: () -> Unit) = Unit

        override fun showKeyboard() = Unit

        override fun hideKeyboard() = Unit

        override fun clipboardText(): String = ""

        override fun release() = Unit
    }
}

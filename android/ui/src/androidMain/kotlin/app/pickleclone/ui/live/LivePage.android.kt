package app.pickleclone.ui.live

import android.content.ClipboardManager
import android.content.Context
import android.view.inputmethod.InputMethodManager
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import app.pickleclone.live.LiveCall
import app.pickleclone.protocol.LivePageLoad
import app.pickleclone.protocol.LiveViewEngine

@Composable
internal actual fun rememberLivePage(key: Any, allowed: (String) -> Boolean): LivePage {
    val context = LocalContext.current
    return remember(key, context) { AndroidLivePage(context, LiveWebHolder(allowed)) }
}

private class AndroidLivePage(private val context: Context, private val holder: LiveWebHolder) : LivePage {
    private val input get() = context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager

    @Composable
    override fun View(engine: LiveViewEngine, page: LivePageLoad, modifier: Modifier) {
        AndroidView(modifier = modifier, factory = { holder.obtain(it, engine, page) })
    }

    override fun call(call: LiveCall, then: () -> Unit) = holder.call(call, then)

    override fun showKeyboard() {
        val web = holder.view() ?: return
        web.requestFocus()
        holder.call(LiveCall.keyboard(true)) {
            input.restartInput(web)
            input.showSoftInput(web, 0)
        }
    }

    override fun hideKeyboard() {
        val web = holder.view() ?: return
        holder.call(LiveCall.keyboard(false))
        input.hideSoftInputFromWindow(web.windowToken, 0)
    }

    override fun clipboardText(): String {
        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        return clipboard.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(context)?.toString().orEmpty()
    }

    override fun release() = holder.release()
}

package app.pickleclone.ui.peer

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext

private const val IDS = "ids"

@Composable
internal actual fun rememberSeenStore(): SeenStore {
    val context = LocalContext.current
    return remember(context) {
        object : SeenStore {
            private fun prefs() = context.getSharedPreferences("pickle_seen", Context.MODE_PRIVATE)

            override fun ids(): Set<String> = prefs().getStringSet(IDS, emptySet()).orEmpty()

            override fun save(ids: Set<String>) = prefs().edit().putStringSet(IDS, ids).apply()
        }
    }
}

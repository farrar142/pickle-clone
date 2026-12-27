package app.pickleclone.ui.peer

import androidx.compose.runtime.Composable
import platform.Foundation.NSUserDefaults

private const val KEY = "pickle_seen.ids"

private val store = object : SeenStore {
    override fun ids(): Set<String> = NSUserDefaults.standardUserDefaults.stringArrayForKey(KEY).orEmpty().filterIsInstance<String>().toSet()

    override fun save(ids: Set<String>) = NSUserDefaults.standardUserDefaults.setObject(ids.toList(), forKey = KEY)
}

@Composable
internal actual fun rememberSeenStore(): SeenStore = store

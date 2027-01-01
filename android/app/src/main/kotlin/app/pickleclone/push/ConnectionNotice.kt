package app.pickleclone.push

import android.content.Context
import app.pickleclone.R

private const val CONNECTION_ID = 6

/** `type=connection` 알림(다시 연결). */
@Suppress("UNUSED_PARAMETER")
internal fun connectionNotice(context: Context, data: Map<String, String>): Notice? {
    if (data["type"] != "connection") return null
    val id = data["connectionId"]?.takeIf { it.isNotBlank() } ?: return null
    val title = data["title"]?.takeIf { it.isNotBlank() } ?: return null
    return Notice(id, CONNECTION_ID, PushNotifier.GENERAL_CHANNEL_ID, R.string.general_channel, title)
}

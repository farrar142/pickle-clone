package app.pickleclone.push

import android.content.Context
import app.pickleclone.R

private const val CONNECTION_ID = 6
private const val NEARBY_ID = 17

/** `type=connection` 알림(다시 연결). */
@Suppress("UNUSED_PARAMETER")
internal fun connectionNotice(context: Context, data: Map<String, String>): Notice? {
    if (data["type"] != "connection") return null
    val id = data["connectionId"]?.takeIf { it.isNotBlank() } ?: return null
    val title = data["title"]?.takeIf { it.isNotBlank() } ?: return null
    return Notice(id, CONNECTION_ID, PushNotifier.GENERAL_CHANNEL_ID, R.string.general_channel, title)
}

/** 도착·출발·먼 이동 때의 말(`type=nearby`). 누르면 채팅이다. */
internal fun nearbyNotice(context: Context, data: Map<String, String>): Notice? {
    if (data["type"] != "nearby") return null
    val title = data["title"]?.takeIf { it.isNotBlank() } ?: return null
    return Notice("nearby", NEARBY_ID, PushNotifier.GENERAL_CHANNEL_ID, R.string.general_channel, title, intent = PushNotifier.openChatIntent(context, ""))
}

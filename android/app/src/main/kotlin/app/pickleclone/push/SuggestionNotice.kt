package app.pickleclone.push

import android.content.Context
import app.pickleclone.R

private const val SUGGESTION_ID = 18

/** `type=suggestion` 알림. 제목은 서버의 고정 문구이고(메일·일정 글이 없다) 한 칸만 쓴다. */
@Suppress("UNUSED_PARAMETER")
internal fun suggestionNotice(context: Context, data: Map<String, String>): Notice? {
    if (data["type"] != "suggestion") return null
    val title = data["title"]?.takeIf { it.isNotBlank() } ?: return null
    return Notice("suggestion", SUGGESTION_ID, PushNotifier.PEER_CHANNEL_ID, R.string.push_peer_channel, title, replies = true, urgent = true)
}

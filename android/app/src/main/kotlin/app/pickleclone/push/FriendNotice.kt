package app.pickleclone.push

import android.content.Context
import app.pickleclone.R

private const val FRIEND_ID = 14

/** `type=friend_request`·`friend_accept`·`friend_birthday` 알림(명세 21 §6·§16.16). 누르면 연락처를 연다. 제목에 이름이 있어 같은 사람의 것은 한 줄로 남는다. */
internal fun friendNotice(context: Context, data: Map<String, String>): Notice? {
    val type = data["type"]?.takeIf { it == "friend_request" || it == "friend_accept" || it == "friend_birthday" } ?: return null
    val title = data["title"]?.takeIf { it.isNotBlank() } ?: return null
    return Notice("$type:$title", FRIEND_ID, PushNotifier.FRIEND_CHANNEL_ID, R.string.friend_channel, title, intent = PushNotifier.openContactsIntent(context))
}

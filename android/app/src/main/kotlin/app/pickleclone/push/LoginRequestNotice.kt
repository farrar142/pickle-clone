package app.pickleclone.push

import android.content.Context
import app.pickleclone.R

private const val LOGIN_REQUEST_ID = 15
private const val NEW_LOGIN_ID = 16

/** `type=login_request` 알림(명세 21 §16.25, 누르면 승인 창이 뜬다)과 `new_login`(§16.27). */
internal fun loginRequestNotice(context: Context, data: Map<String, String>): Notice? {
    val type = data["type"]
    if (type != "login_request" && type != "new_login") return null
    val title = data["title"]?.takeIf { it.isNotBlank() } ?: return null
    return Notice(type, if (type == "new_login") NEW_LOGIN_ID else LOGIN_REQUEST_ID, PushNotifier.LOGIN_CHANNEL_ID, R.string.login_request_channel, title, intent = PushNotifier.openChatIntent(context, ""))
}

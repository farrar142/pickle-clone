package app.pickleclone.push

import android.content.Context
import app.pickleclone.R

private const val LOGIN_REQUEST_ID = 15

/** `type=login_request` 알림(명세 21 §16.25). 누르면 앱을 열고 승인 창이 뜬다. */
internal fun loginRequestNotice(context: Context, data: Map<String, String>): Notice? {
    if (data["type"] != "login_request") return null
    val title = data["title"]?.takeIf { it.isNotBlank() } ?: return null
    return Notice("login_request", LOGIN_REQUEST_ID, PushNotifier.LOGIN_CHANNEL_ID, R.string.login_request_channel, title, intent = PushNotifier.openChatIntent(context, ""))
}

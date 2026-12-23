package kr.co.sandcorp.pickle.push

import android.content.Context
import kr.co.sandcorp.pickle.R

/** `type=phone` 알림(연습 전화의 걸려 옴·주인 질문·결과). 제목·본문은 서버의 고정 문구이고(옛 서버는 본문이 없다) 전화마다 한 칸이다. 누르면 그 전화의 받는 화면. */
internal fun phoneNotice(context: Context, data: Map<String, String>): Notice? {
    if (data["type"] != "phone") return null
    val phoneCallId = data["phoneCallId"]?.takeIf { it.isNotBlank() } ?: return null
    val title = data["title"]?.takeIf { it.isNotBlank() } ?: return null
    return Notice(phoneCallId, PushNotifier.PHONE_ID, "phone", R.string.phone_channel, title, PushNotifier.openPhoneIntent(context, phoneCallId), urgent = true, body = data["body"]?.takeIf { it.isNotBlank() })
}

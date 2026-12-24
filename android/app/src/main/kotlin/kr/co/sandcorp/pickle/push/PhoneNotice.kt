package kr.co.sandcorp.pickle.push

import android.content.Context
import kr.co.sandcorp.pickle.R

/** 걸려 온 알림이 남는 시간: 서버가 전화를 울리는 시간. */
private const val RING_TIMEOUT_MS = 60_000L

/**
 * 같은 칸에 오는 주인 질문·결과의 표시 시간. 표시 시간을 주지 않으면 Android 14 까지는 앞의 걸려 온 알림에
 * 건 만료가 남아 덮어쓴 알림까지 거둔다. 새 값으로 그 만료를 뒤로 민다.
 */
private const val PHONE_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1_000L

/** `type=phone` 알림(연습 전화의 걸려 옴·주인 질문·결과). 제목·본문은 서버의 고정 문구이고(옛 서버는 본문이 없다) 전화마다 한 칸이다. 누르면 그 전화의 받는 화면. */
internal fun phoneNotice(context: Context, data: Map<String, String>): Notice? {
    if (data["type"] != "phone") return null
    val phoneCallId = data["phoneCallId"]?.takeIf { it.isNotBlank() } ?: return null
    val title = data["title"]?.takeIf { it.isNotBlank() } ?: return null
    val timeoutMs = if (data["ringing"] == null) PHONE_TIMEOUT_MS else RING_TIMEOUT_MS
    return Notice(phoneCallId, PushNotifier.PHONE_ID, "phone", R.string.phone_channel, title, PushNotifier.openPhoneIntent(context, phoneCallId), urgent = true, body = data["body"]?.takeIf { it.isNotBlank() }, timeoutMs = timeoutMs)
}

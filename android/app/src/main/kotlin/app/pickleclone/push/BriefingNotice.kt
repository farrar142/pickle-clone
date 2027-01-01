package app.pickleclone.push

import android.content.Context
import app.pickleclone.R

private const val BRIEFING_ID = 10

/** `type=briefing` 알림. 문구는 앱에 고정하고(푸시의 글을 쓰지 않는다) 한 칸만 쓴다. */
internal fun briefingNotice(context: Context, data: Map<String, String>): Notice? {
    if (data["type"] != "briefing") return null
    return Notice("briefing", BRIEFING_ID, "briefing", R.string.briefing_channel, context.getString(R.string.briefing_ready), replies = true)
}

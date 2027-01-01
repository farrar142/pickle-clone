package app.pickleclone.push

import android.content.Context
import app.pickleclone.R

private const val SCHEDULE_ID = 11
private const val SCHEDULE_CHANNEL_ID = "schedule"

/** `type=schedule` 알림. 제목은 서버가 정하고(알림은 예약의 이름) 예약마다 한 칸이다. */
@Suppress("UNUSED_PARAMETER")
internal fun scheduleNotice(context: Context, data: Map<String, String>): Notice? {
    if (data["type"] != "schedule") return null
    val scheduleId = data["scheduleId"]?.takeIf { it.isNotBlank() } ?: return null
    val title = data["title"]?.takeIf { it.isNotBlank() } ?: return null
    return Notice(scheduleId, SCHEDULE_ID, SCHEDULE_CHANNEL_ID, R.string.schedules_channel, title, replies = true)
}
